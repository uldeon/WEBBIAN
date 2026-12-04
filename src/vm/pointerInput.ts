/**
 * Direct PS/2 mouse wiring.
 *
 * v86's stock browser adapter has two behaviours that break input in an embedded
 * preview:
 *
 *  - it only forwards relative motion while `document.pointerLockElement` is set,
 *    so a refused (or later released) pointer lock freezes the guest pointer;
 *  - it calls `preventDefault()` on mousedown, which cancels the browser's default
 *    focus transfer, so the page never gains focus and receives no key events.
 *
 * The guest's X server is bound to the REL evdev node, so relative packets are the
 * only useful wire format. This module owns that conversation: host mouse events
 * become PS/2 movement, button and wheel packets on the emulator bus. Pointer lock
 * is then a convenience — it pins the host cursor and removes the screen edge —
 * instead of a requirement.
 */

export interface MouseBus {
    send(channel: string, args: number[]): void;
}

export interface PointerInputOptions {
    bus: MouseBus;
    /** Whether an event belongs to the guest screen. */
    isOverScreen: (event: MouseEvent) => boolean;
    /** Guest pixels per CSS pixel, so motion follows the scaled framebuffer. */
    scale: () => number;
}

/** A PS/2 movement packet carries signed bytes, so larger moves must be split. */
const MAX_AXIS = 127;

const BUTTON_COUNT = 3;

export function installPointerInput({
    bus,
    isOverScreen,
    scale,
}: PointerInputOptions): () => void {
    const pressed = new Array<boolean>(BUTTON_COUNT).fill(false);
    let remainderX = 0;
    let remainderY = 0;
    let lastX = 0;
    let lastY = 0;
    let primed = false;

    const captured = () => Boolean(document.pointerLockElement);
    const inGuest = (event: MouseEvent) => captured() || isOverScreen(event);

    const sendButtons = () => {
        bus.send("mouse-click", [
            pressed[0] ? 1 : 0,
            pressed[1] ? 1 : 0,
            pressed[2] ? 1 : 0,
        ]);
    };

    const sendMotion = (deltaX: number, deltaY: number) => {
        const factor = scale();
        remainderX += deltaX * factor;
        remainderY += deltaY * factor;
        let x = Math.trunc(remainderX);
        let y = Math.trunc(remainderY);
        if (x === 0 && y === 0) return;
        remainderX -= x;
        remainderY -= y;
        while (x !== 0 || y !== 0) {
            const stepX = Math.max(-MAX_AXIS, Math.min(MAX_AXIS, x));
            const stepY = Math.max(-MAX_AXIS, Math.min(MAX_AXIS, y));
            // PS/2 reports Y upwards, the browser reports it downwards.
            bus.send("mouse-delta", [stepX, -stepY]);
            x -= stepX;
            y -= stepY;
        }
    };

    const onMove = (event: MouseEvent) => {
        if (!inGuest(event)) return;
        const moved =
            typeof event.movementX === "number"
                ? [event.movementX, event.movementY]
                : null;
        if (moved && (moved[0] || moved[1])) {
            lastX = event.clientX;
            lastY = event.clientY;
            primed = true;
            sendMotion(moved[0], moved[1]);
            return;
        }
        // Browsers without movementX fall back to the distance travelled.
        const deltaX = event.clientX - lastX;
        const deltaY = event.clientY - lastY;
        lastX = event.clientX;
        lastY = event.clientY;
        if (!primed) {
            primed = true;
            return;
        }
        sendMotion(deltaX, deltaY);
    };

    const onDown = (event: MouseEvent) => {
        if (!inGuest(event) || event.button >= BUTTON_COUNT) return;
        lastX = event.clientX;
        lastY = event.clientY;
        primed = true;
        pressed[event.button] = true;
        sendButtons();
        // Deliberately no preventDefault(): cancelling mousedown also cancels the
        // focus transfer, and the keyboard needs this document focused.
    };

    const onUp = (event: MouseEvent) => {
        if (event.button >= BUTTON_COUNT || !pressed[event.button]) return;
        pressed[event.button] = false;
        sendButtons();
    };

    const onWheel = (event: WheelEvent) => {
        if (!inGuest(event)) return;
        event.preventDefault();
        if (!event.deltaY) return;
        bus.send("mouse-wheel", [event.deltaY < 0 ? 1 : -1, 0]);
    };

    const onContextMenu = (event: MouseEvent) => {
        if (!inGuest(event)) return;
        event.preventDefault();
    };

    const releaseAll = () => {
        if (!pressed.includes(true)) return;
        pressed.fill(false);
        sendButtons();
    };

    window.addEventListener("mousemove", onMove, { passive: true });
    window.addEventListener("mousedown", onDown);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("blur", releaseAll);

    return () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mousedown", onDown);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("wheel", onWheel);
        window.removeEventListener("contextmenu", onContextMenu);
        window.removeEventListener("blur", releaseAll);
    };
}
