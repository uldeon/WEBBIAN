export interface V86Instance {
    add_listener(event: string, callback: (...args: any[]) => void): void;
    remove_listener?(event: string, callback: (...args: any[]) => void): void;
    serial0_send(data: string): void;
    bus: {
        send(name: string, args?: unknown[]): void;
        register(name: string, callback: (...args: any[]) => void, target?: unknown): void;
    };
    keyboard_adapter?: {
        emu_enabled: boolean;
        destroy?: () => void;
    };
    mouse_set_enabled?(enabled: boolean): void;
    /** Inner emulator (minified internals: devices, disks, state). */
    v86?: unknown;
    run(): void | Promise<void>;
    restart(): void;
    stop(): Promise<void> | void;
    destroy(): Promise<void> | void;
}

declare global {
    interface Window {
        V86?: new (options: Record<string, unknown>) => V86Instance;
    }
}
