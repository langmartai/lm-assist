'use client';

import type { CSSProperties } from 'react';

export interface NavIconProps {
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
}

/**
 * Custom 24x24 `currentColor` geometric SVG icons for AI surfaces and connectors
 * that Lucide does not provide distinct brand marks for. Matches Lucide props.
 */

/** Four-pointed curved Gemini star. */
export function GeminiIcon({ size = 18, strokeWidth = 1.6, className, style }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <path d="M12 2.25C12.35 7.45 16.55 11.65 21.75 12C16.55 12.35 12.35 16.55 12 21.75C11.65 16.55 7.45 12.35 2.25 12C7.45 11.65 11.65 7.45 12 2.25Z" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Upward lifted delta rising through an orbital ellipse (Antigravity). */
export function AntigravityIcon({ size = 18, strokeWidth = 1.6, className, style }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <path d="M5 17.5C3.5 16.4 3 15 4.2 13.7C5.4 12.4 8.5 11.5 12 11.5C15.5 11.5 18.6 12.4 19.8 13.7C21 15 20.5 16.4 19 17.5" />
      <path d="M12 3.5L17.2 15.2L12 12.6L6.8 15.2L12 3.5Z" />
      <path d="M9.2 19.8H14.8" />
    </svg>
  );
}

/** Interlocking CO twin rings / infinity mark (Google Colab). */
export function ColabIcon({ size = 18, strokeWidth = 1.7, className, style }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <path d="M10.4 15.4A4.5 4.5 0 1 1 10.4 8.6" />
      <circle cx="16.2" cy="12" r="4.5" />
      <path d="M10.2 10.2L13.1 13.1" opacity="0.7" />
    </svg>
  );
}

/** 8-ray sunburst spark (Claude Sessions). */
export function ClaudeIcon({ size = 18, strokeWidth = 1.8, className, style }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <line x1="12" y1="3" x2="12" y2="8.2" />
      <line x1="12" y1="15.8" x2="12" y2="21" />
      <line x1="3" y1="12" x2="8.2" y2="12" />
      <line x1="15.8" y1="12" x2="21" y2="12" />
      <line x1="5.6" y1="5.6" x2="9.2" y2="9.2" />
      <line x1="14.8" y1="14.8" x2="18.4" y2="18.4" />
      <line x1="18.4" y1="5.6" x2="14.8" y2="9.2" />
      <line x1="9.2" y1="14.8" x2="5.6" y2="18.4" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Chat bubble with phone handset mark (WhatsApp connector). */
export function WhatsAppIcon({ size = 18, strokeWidth = 1.6, className, style }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <path d="M20.5 11.7A8.5 8.5 0 0 1 7.9 19.1L3.5 20.5L4.9 16.3A8.5 8.5 0 1 1 20.5 11.7Z" />
      <path d="M9.4 8.7C9.1 8.7 8.5 9.1 8.5 10C8.5 11.6 10.7 14.3 13 15.1C14.1 15.5 14.9 15.2 15.3 14.5C15.5 14.2 15.5 13.9 15.2 13.7L14 13C13.8 12.9 13.5 12.9 13.3 13.2L12.9 13.6C12 13.3 10.7 12.1 10.3 11.1L10.7 10.7C10.9 10.5 11 10.2 10.8 10L10.2 8.9C10 8.7 9.7 8.7 9.4 8.7Z" />
    </svg>
  );
}

/** Rounded square badge with `in` glyph (LinkedIn connector). */
export function LinkedInIcon({ size = 18, strokeWidth = 1.6, className, style }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <line x1="8" y1="10.5" x2="8" y2="16.5" />
      <circle cx="8" cy="7.5" r="0.9" fill="currentColor" stroke="none" />
      <path d="M12 16.5V10.5" />
      <path d="M12 12.6C12 11.3 13 10.4 14.3 10.4C15.6 10.4 16.5 11.3 16.5 12.6V16.5" />
    </svg>
  );
}
