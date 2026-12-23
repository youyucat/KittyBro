import React from 'react';

type P = { size?: number; className?: string };
const S = ({ size = 18, className, children }: P & { children: React.ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>{children}</svg>
);

export const IconSparkles = (p: P) => <S {...p}><path d="M12 3l1.7 4.3L18 9l-4.3 1.7L12 15l-1.7-4.3L6 9l4.3-1.7Z" /><path d="M19 14l.8 2.2L22 17l-2.2.8L19 20l-.8-2.2L16 17l2.2-.8Z" /><path d="M5 15l.6 1.4L7 17l-1.4.6L5 19l-.6-1.4L3 17l1.4-.6Z" /></S>;
export const IconChip = (p: P) => <S {...p}><rect x="7" y="7" width="10" height="10" rx="2" /><path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4" /></S>;
export const IconFolder = (p: P) => <S {...p}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></S>;
export const IconFile = (p: P) => <S {...p}><path d="M6 3h8l4 4v14H6Z" /><path d="M14 3v4h4M9 12h6M9 16h6" /></S>;
export const IconSearch = (p: P) => <S {...p}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></S>;
export const IconQuestion = (p: P) => <S {...p}><circle cx="12" cy="12" r="9" /><path d="M9.2 9.2a2.9 2.9 0 1 1 4.1 2.6c-.8.4-1.3 1-1.3 1.9v.2" /><circle cx="12" cy="17.2" r="0.8" fill="currentColor" stroke="none" /></S>;
export const IconGit = (p: P) => <S {...p}><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="8" r="2" /><path d="M6 7v10M18 10c0 4-6 3-12 4" /></S>;
export const IconPlus = (p: P) => <S {...p}><path d="M12 5v14M5 12h14" /></S>;
export const IconChevronRight = (p: P) => <S {...p}><path d="m9 6 6 6-6 6" /></S>;
export const IconChevronDown = (p: P) => <S {...p}><path d="m6 9 6 6 6-6" /></S>;
export const IconShield = (p: P) => <S {...p}><path d="M12 3 4.5 6v5.5c0 4.3 3 8.2 7.5 9.5 4.5-1.3 7.5-5.2 7.5-9.5V6Z" /><path d="M12 8v4M12 15.5h.01" /></S>;
export const IconPlugin = (p: P) => <S {...p}><path d="M9.5 3.5h5v2.8a1.7 1.7 0 1 0 3.4 0V3.5H21v7h-2.8a1.7 1.7 0 1 0 0 3.4H21v6.6h-7v-2.8a1.7 1.7 0 1 0-3.4 0v2.8H3.5v-7h3a1.7 1.7 0 1 0 0-3.4h-3v-6.6h6Z" /></S>;
export const IconSliders = (p: P) => <S {...p}><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" /><circle cx="15" cy="6" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="17" cy="18" r="2" /></S>;
export const IconSearchTiny = IconSearch;
export const IconCompile = (p: P) => <S {...p}><rect x="6" y="9" width="12" height="10" rx="2" /><path d="M9 7 12 4l3 3M12 4v7" /><path d="M9 19v1.5M15 19v1.5M9 12.5h.01M15 12.5h.01M9 16h.01M15 16h.01" /></S>;
export const IconFlash = (p: P) => <S {...p}><path d="M12 3v11M8 10.5l4 4 4-4M5 20h14" /></S>;
export const IconBuildFlash = (p: P) => <S {...p}><rect x="6" y="9" width="12" height="10" rx="2" /><path d="M12 3.5v7M9.5 8 12 10.5 14.5 8" /><path d="M9 19v1.5M15 19v1.5M9 12.5h.01M15 12.5h.01M9 16h.01M15 16h.01" /></S>;
export const IconTerminal = (p: P) => <S {...p}><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="m7 9 3 3-3 3M13 15h4" /></S>;
export const IconPlay = (p: P) => <S {...p}><path d="M7 5v14l12-7Z" fill="currentColor" stroke="none" /></S>;
export const IconStop = (p: P) => <S {...p}><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" /></S>;
export const IconSend = (p: P) => <S {...p}><path d="M4 12 20 4l-6 16-3.2-6.8L4 12Z" /><path d="m10.8 13.2 4.2-4.2" /></S>;
export const IconCheck = (p: P) => <S {...p}><path d="m5 12.5 4.5 4.5L19 7.5" /></S>;
export const IconX = (p: P) => <S {...p}><path d="m6 6 12 12M18 6 6 18" /></S>;
export const IconPanel = (p: P) => <S {...p}><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M15 4v16" /></S>;
export const IconRefresh = (p: P) => <S {...p}><path d="M20 11a8 8 0 0 0-14.3-4.2L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.2L20 16M20 20v-4h-4" /></S>;
export const IconUsb = (p: P) => <S {...p}><path d="M12 21V7M12 7V3M9 5l3-2 3 2M12 11l-4-3M12 15l4-3M8 14v-3M16 16v-3M12 21l-2.5-2.5M12 21l2.5-2.5" /></S>;
export const IconPlug = (p: P) => <S {...p}><path d="M9 3v6M15 3v6M6 9h12v3a6 6 0 0 1-12 0ZM12 18v3" /></S>;
export const IconHammer = (p: P) => <S {...p}><path d="M14.5 6.5a3.5 3.5 0 0 0-4.6 4.6L4 17l3 3 5.9-5.9a3.5 3.5 0 0 0 4.6-4.6l-2.1 2.1-2.4-2.4Z" /></S>;
export const IconBook = (p: P) => <S {...p}><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2Z" /><path d="M4 19V5M9 7h6M9 11h6" /></S>;
export const IconGear = (p: P) => <S {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1Z" /></S>;
export const IconTrash = (p: P) => <S {...p}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" /></S>;
export const IconBox = (p: P) => <S {...p}><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9Z" /><path d="M4 7.5 12 12l8-4.5M12 12v9" /></S>;
export const IconAlert = (p: P) => <S {...p}><path d="M12 4 2.8 19.5h18.4Z" /><path d="M12 10v4M12 17h.01" /></S>;
export const IconClock = (p: P) => <S {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></S>;
export const IconExternal = (p: P) => <S {...p}><path d="M14 4h6v6M20 4l-9 9M10 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" /></S>;
export const IconActivity = (p: P) => <S {...p}><path d="M3 12h4l2.5-7 5 14L17 12h4" /></S>;
export const IconServer = (p: P) => <S {...p}><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M7 7.5h.01M7 16.5h.01" /></S>;
export const IconScope = (p: P) => <S {...p}><rect x="3" y="4" width="18" height="15" rx="2.5" /><path d="M6 12h2l1.6-4.5 3 9 1.8-5.5L16 12h2.2" /><path d="M8 22h8" /></S>;
export const IconMemory = (p: P) => <S {...p}><rect x="4" y="6" width="16" height="12" rx="2" /><path d="M8 6V4M12 6V4M16 6V4M8 20v-2M12 20v-2M16 20v-2M7.5 10h9M7.5 14h5" /></S>;
export const IconRtt = (p: P) => <S {...p}><path d="M8 20V5M4.5 8.5 8 5l3.5 3.5" /><path d="M16 4v15M12.5 15.5 16 19l3.5-3.5" /></S>;
export const IconPause = (p: P) => <S {...p}><rect x="7" y="5" width="3.5" height="14" rx="1" fill="currentColor" stroke="none" /><rect x="13.5" y="5" width="3.5" height="14" rx="1" fill="currentColor" stroke="none" /></S>;
export const IconDownload = (p: P) => <S {...p}><path d="M12 4v11M8 11.5l4 4 4-4M5 20h14" /></S>;
export const IconThink = (p: P) => <S {...p}><path d="M12 3a5.5 5.5 0 0 0-5.5 5.5c0 2 1 3.4 2.3 4.4.6.5 1 1.2 1 2.1V16h4.4v-1c0-.9.4-1.6 1-2.1 1.3-1 2.3-2.4 2.3-4.4A5.5 5.5 0 0 0 12 3Z" /><path d="M9.5 19.5h5M10.5 22h3" /></S>;
