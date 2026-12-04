import { useId } from "react";

export function WebianMark({
    size = 28,
    className,
}: {
    size?: number;
    className?: string;
}) {
    const gradientId = useId();
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 64 64"
            fill="none"
            className={className}
            aria-hidden="true"
        >
            <defs>
                <linearGradient id={gradientId} x1="8" y1="8" x2="54" y2="58">
                    <stop stopColor="#7dd3fc" />
                    <stop offset="0.52" stopColor="#a5b4fc" />
                    <stop offset="1" stopColor="#c4b5fd" />
                </linearGradient>
            </defs>
            <rect
                x="2.5"
                y="2.5"
                width="59"
                height="59"
                rx="18"
                fill="rgba(125,211,252,0.075)"
                stroke="rgba(186,230,253,0.22)"
            />
            <path
                d="M14 20.5 23.5 46 32 28.5 40.5 46 50 20.5"
                stroke={`url(#${gradientId})`}
                strokeWidth="4.5"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
            <circle cx="49.5" cy="14.5" r="3.4" fill="#86efac" />
        </svg>
    );
}
