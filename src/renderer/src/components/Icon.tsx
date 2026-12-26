// 统一图标组件（Lucide 底座，24 网格，currentColor）
// 用法：<Icon name="play" size={18} className="..." />
// strokeWidth 默认 1.75，需要更细/更粗在调用处传
import React from 'react'

export type IconName =
  | 'arrow-up'
  | 'chevron-down'
  | 'chevron-left'
  | 'chevron-right'
  | 'home'
  | 'layers'
  | 'nas'
  | 'list'
  | 'sort'
  | 'tv'
  | 'collapse'
  | 'equalizer'
  | 'expand'
  | 'lyrics'
  | 'pause'
  | 'play'
  | 'bell'
  | 'playlist'
  | 'repeat'
  | 'repeat-one'
  | 'skip-back'
  | 'skip-next'
  | 'skip-prev'
  | 'swap'
  | 'transfer'
  | 'volume'
  | 'window-mini'
  | 'chat'
  | 'check'
  | 'close'
  | 'copy'
  | 'download'
  | 'drag-grip'
  | 'edit'
  | 'filter'
  | 'globe'
  | 'grid'
  | 'heart'
  | 'link'
  | 'list-plus'
  | 'pencil'
  | 'pin'
  | 'shirt'
  | 'plus'
  | 'qr'
  | 'refresh'
  | 'search'
  | 'settings'
  | 'star'
  | 'trash'
  | 'trash-plus'
  | 'undo'
  | 'file'
  | 'folder'
  | 'folder-plus'
  | 'tag'
  | 'alert'
  | 'check-circle'
  | 'clock'
  | 'info'
  | 'lock'
  | 'eye'
  | 'eye-off'
  | 'monitor'
  | 'screen-off'
  | 'taskbar'
  | 'window-close'
  | 'window-max'
  | 'window-min'
  | 'window-restore'
  | 'douban'
  | 'music-note'
  | 'fullscreen'
  | 'next'
  | 'play-circle'
  | 'prev'
  | 'queue-play'
  | 'check-square'
  | 'locate'
  | 'mixer'
  | 'power'
  | 'toolbox'
  | 'auto-fix'
  | 'broadcast'
  | 'sparkle'
  | 'theme'
  | 'palette'
  | 'external'

const ALIAS: Record<string, IconName> = {
  "continue": "play-circle",
  "left": "chevron-left",
  "right": "chevron-right",
  "live": "tv",
  "min": "window-min",
  "max": "window-max",
  "restore": "window-restore",
  "skipNext": "skip-next",
  "skipPrev": "skip-prev",
  "windowMini": "window-mini",
  "window-close-10": "window-close",
  "window-max-10": "window-max",
  "window-min-10": "window-min",
  "window-restore-10": "window-restore",
  "settings-solid": "settings",
  "settings-slider": "settings"
}

const BODY: Record<IconName, React.ReactElement> = {
  'arrow-up': (<><path d="m5 12 7-7 7 7"  />
  <path d="M12 19V5"  /></>),
  'chevron-down': (<><path d="m6 9 6 6 6-6"  /></>),
  'chevron-left': (<><path d="m15 18-6-6 6-6"  /></>),
  'chevron-right': (<><path d="m9 18 6-6-6-6"  /></>),
  'home': (<><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"  />
  <path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"  /></>),
  'layers': (<><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"  />
  <path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"  />
  <path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"  /></>),
  'nas': (<><rect x="3" y="4" width="18" height="7" rx="2"  />
  <rect x="3" y="13" width="18" height="7" rx="2"  />
  <path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6"  /></>),
  'list': (<><path d="M3 5h.01"  />
  <path d="M3 12h.01"  />
  <path d="M3 19h.01"  />
  <path d="M8 5h13"  />
  <path d="M8 12h13"  />
  <path d="M8 19h13"  /></>),
  'sort': (<><path d="m21 16-4 4-4-4"  />
  <path d="M17 20V4"  />
  <path d="m3 8 4-4 4 4"  />
  <path d="M7 4v16"  /></>),
  'tv': (<><path d="m17 2-5 5-5-5"  />
  <rect width="20" height="15" x="2" y="7" rx="2"  /></>),
  'collapse': (<><path d="M8 3v3a2 2 0 0 1-2 2H3"  />
  <path d="M21 8h-3a2 2 0 0 1-2-2V3"  />
  <path d="M3 16h3a2 2 0 0 1 2 2v3"  />
  <path d="M16 21v-3a2 2 0 0 1 2-2h3"  /></>),
  'equalizer': (<><path d="M10 8h4"  />
  <path d="M12 21v-9"  />
  <path d="M12 8V3"  />
  <path d="M17 16h4"  />
  <path d="M19 12V3"  />
  <path d="M19 21v-5"  />
  <path d="M3 14h4"  />
  <path d="M5 10V3"  />
  <path d="M5 21v-7"  /></>),
  'expand': (<><path d="M8 3H5a2 2 0 0 0-2 2v3"  />
  <path d="M21 8V5a2 2 0 0 0-2-2h-3"  />
  <path d="M3 16v3a2 2 0 0 0 2 2h3"  />
  <path d="M16 21h3a2 2 0 0 0 2-2v-3"  /></>),
  'lyrics': (<><path d="M21 5H3"  />
  <path d="M15 12H3"  />
  <path d="M17 19H3"  /></>),
  'pause': (<><rect x="14" y="3" width="5" height="18" rx="1"  />
  <rect x="5" y="3" width="5" height="18" rx="1"  /></>),
  'play': (<><path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"  /></>),
  'bell': (<><path d="M10.268 21a2 2 0 0 0 3.464 0"  />
  <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"  /></>),
  'playlist': (<><path d="M16 5H3"  />
  <path d="M11 12H3"  />
  <path d="M11 19H3"  />
  <path d="M21 16V5"  />
  <circle cx="18" cy="16" r="3"  /></>),
  'repeat': (<><path d="m17 2 4 4-4 4"  />
  <path d="M3 11v-1a4 4 0 0 1 4-4h14"  />
  <path d="m7 22-4-4 4-4"  />
  <path d="M21 13v1a4 4 0 0 1-4 4H3"  /></>),
  'repeat-one': (<><path d="m17 2 4 4-4 4"  />
  <path d="M3 11v-1a4 4 0 0 1 4-4h14"  />
  <path d="m7 22-4-4 4-4"  />
  <path d="M21 13v1a4 4 0 0 1-4 4H3"  />
  <path d="M11 10h1v4"  /></>),
  'skip-back': (<><path d="M12 6a2 2 0 0 0-3.414-1.414l-6 6a2 2 0 0 0 0 2.828l6 6A2 2 0 0 0 12 18z"  />
  <path d="M22 6a2 2 0 0 0-3.414-1.414l-6 6a2 2 0 0 0 0 2.828l6 6A2 2 0 0 0 22 18z"  /></>),
  'skip-next': (<><path d="M12 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 12 18z"  />
  <path d="M2 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 2 18z"  /></>),
  'skip-prev': (<><path d="M17.971 4.285A2 2 0 0 1 21 6v12a2 2 0 0 1-3.029 1.715l-9.997-5.998a2 2 0 0 1-.003-3.432z"  />
  <path d="M3 20V4"  /></>),
  'swap': (<><path d="M8 3 4 7l4 4"  />
  <path d="M4 7h16"  />
  <path d="m16 21 4-4-4-4"  />
  <path d="M20 17H4"  /></>),
  'transfer': (<><path d="m16 3 4 4-4 4"  />
  <path d="M20 7H4"  />
  <path d="m8 21-4-4 4-4"  />
  <path d="M4 17h16"  /></>),
  'volume': (<><path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"  />
  <path d="M16 9a5 5 0 0 1 0 6"  />
  <path d="M19.364 18.364a9 9 0 0 0 0-12.728"  /></>),
  'window-mini': (<><path d="M2 10h6V4"  />
  <path d="m2 4 6 6"  />
  <path d="M21 10V7a2 2 0 0 0-2-2h-7"  />
  <path d="M3 14v2a2 2 0 0 0 2 2h3"  />
  <rect x="12" y="14" width="10" height="7" rx="1"  /></>),
  'chat': (<><path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"  /></>),
  'check': (<><path d="M20 6 9 17l-5-5"  /></>),
  'close': (<><path d="M18 6 6 18"  />
  <path d="m6 6 12 12"  /></>),
  'copy': (<><rect width="14" height="14" x="8" y="8" rx="2" ry="2"  />
  <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"  /></>),
  'download': (<><path d="M12 15V3"  />
  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"  />
  <path d="m7 10 5 5 5-5"  /></>),
  'drag-grip': (<><circle cx="9" cy="12" r="1"  />
  <circle cx="9" cy="5" r="1"  />
  <circle cx="9" cy="19" r="1"  />
  <circle cx="15" cy="12" r="1"  />
  <circle cx="15" cy="5" r="1"  />
  <circle cx="15" cy="19" r="1"  /></>),
  'edit': (<><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"  />
  <path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"  /></>),
  'filter': (<><path d="M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"  /></>),
  'globe': (<><circle cx="12" cy="12" r="10"  />
  <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"  />
  <path d="M2 12h20"  /></>),
  'grid': (<><rect width="7" height="7" x="3" y="3" rx="1"  />
  <rect width="7" height="7" x="14" y="3" rx="1"  />
  <rect width="7" height="7" x="14" y="14" rx="1"  />
  <rect width="7" height="7" x="3" y="14" rx="1"  /></>),
  'heart': (<><path d="M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"  /></>),
  'link': (<><path d="m11 6 1.5-1.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5L18 13"  />
  <path d="m13 18-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11"  />
  <path d="m9 15 6-6"  /></>),
  'list-plus': (<><path d="M16 5H3"  />
  <path d="M11 12H3"  />
  <path d="M16 19H3"  />
  <path d="M18 9v6"  />
  <path d="M21 12h-6"  /></>),
  'pencil': (<><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"  />
  <path d="m15 5 4 4"  /></>),
  'pin': (<><path d="M12 17v5"  />
  <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"  /></>),
  'shirt': (<><path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 .55.45 1 1 1h10c.55 0 1-.45 1-1V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z"  /></>),
  'plus': (<><path d="M5 12h14"  />
  <path d="M12 5v14"  /></>),
  'qr': (<><rect width="5" height="5" x="3" y="3" rx="1"  />
  <rect width="5" height="5" x="16" y="3" rx="1"  />
  <rect width="5" height="5" x="3" y="16" rx="1"  />
  <path d="M21 16h-3a2 2 0 0 0-2 2v3"  />
  <path d="M21 21v.01"  />
  <path d="M12 7v3a2 2 0 0 1-2 2H7"  />
  <path d="M3 12h.01"  />
  <path d="M12 3h.01"  />
  <path d="M12 16v.01"  />
  <path d="M16 12h1"  />
  <path d="M21 12v.01"  />
  <path d="M12 21v-1"  /></>),
  'refresh': (<><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"  />
  <path d="M21 3v5h-5"  />
  <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"  />
  <path d="M8 16H3v5"  /></>),
  'search': (<><path d="m21 21-4.34-4.34"  />
  <circle cx="11" cy="11" r="8"  /></>),
  'settings': (<><path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"  />
  <circle cx="12" cy="12" r="3"  /></>),
  'star': (<><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z"  /></>),
  'trash': (<><path d="M10 11v6"  />
  <path d="M14 11v6"  />
  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"  />
  <path d="M3 6h18"  />
  <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"  /></>),
  'trash-plus': (<><path d="M10 11v6"  />
  <path d="M14 11v6"  />
  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"  />
  <path d="M3 6h18"  />
  <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"  /></>),
  'undo': (<><path d="M9 14 4 9l5-5"  />
  <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"  /></>),
  'file': (<><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"  />
  <path d="M14 2v5a1 1 0 0 0 1 1h5"  /></>),
  'folder': (<><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"  /></>),
  'folder-plus': (<><path d="M12 10v6"  />
  <path d="M9 13h6"  />
  <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"  /></>),
  'tag': (<><path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"  />
  <circle cx="7.5" cy="7.5" r=".5" fill="currentColor"  /></>),
  'alert': (<><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"  />
  <path d="M12 9v4"  />
  <path d="M12 17h.01"  /></>),
  'check-circle': (<><circle cx="12" cy="12" r="10"  />
  <path d="m16 9-5.5 5.5L8 12"  /></>),
  'clock': (<><circle cx="12" cy="12" r="10"  />
  <path d="M12 6v6l4 2"  /></>),
  'info': (<><circle cx="12" cy="12" r="10"  />
  <path d="M12 16v-4"  />
  <path d="M12 8h.01"  /></>),
  'lock': (<><rect width="18" height="11" x="3" y="11" rx="2" ry="2"  />
  <path d="M7 11V7a5 5 0 0 1 10 0v4"  /></>),
  'eye': (<><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"  />
  <circle cx="12" cy="12" r="3"  /></>),
  'eye-off': (<><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"  />
  <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"  />
  <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"  />
  <path d="m2 2 20 20"  /></>),
  'monitor': (<><rect width="20" height="14" x="2" y="3" rx="2"  />
  <line x1="8" x2="16" y1="21" y2="21"  />
  <line x1="12" x2="12" y1="17" y2="21"  /></>),
  'screen-off': (<><path d="M12 17v4"  />
  <path d="M17 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 1.184-1.826"  />
  <path d="m2 2 20 20"  />
  <path d="M8 21h8"  />
  <path d="M8.656 3H20a2 2 0 0 1 2 2v10a2 2 0 0 1-.293 1.042"  /></>),
  'taskbar': (<><rect width="18" height="18" x="3" y="3" rx="2"  />
  <path d="M3 15h18"  /></>),
  'window-close': (<><path d="M18 6 6 18"  />
  <path d="m6 6 12 12"  /></>),
  'window-max': (<><rect width="18" height="18" x="3" y="3" rx="2"  /></>),
  'window-min': (<><path d="M5 12h14"  /></>),
  'window-restore': (<><rect width="14" height="14" x="8" y="8" rx="2" ry="2"  />
  <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"  /></>),
  'douban': (<><path d="m12.296 3.464 3.02 3.956"  />
  <path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3z"  />
  <path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"  />
  <path d="m6.18 5.276 3.1 3.899"  /></>),
  'music-note': (<><path d="M21 16V3a1 1 0 0 0-1.28-.96l-10 2.917a1 1 0 0 0-.72.96V19"  />
  <circle cx="18" cy="16" r="3"  />
  <circle cx="6" cy="19" r="3"  /></>),
  'fullscreen': (<><path d="M8 3H5a2 2 0 0 0-2 2v3"  />
  <path d="M21 8V5a2 2 0 0 0-2-2h-3"  />
  <path d="M3 16v3a2 2 0 0 0 2 2h3"  />
  <path d="M16 21h3a2 2 0 0 0 2-2v-3"  /></>),
  'next': (<><path d="M21 4v16"  />
  <path d="M6.029 4.285A2 2 0 0 0 3 6v12a2 2 0 0 0 3.029 1.715l9.997-5.998a2 2 0 0 0 .003-3.432z"  /></>),
  'play-circle': (<><path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"  /></>),
  'prev': (<><path d="M17.971 4.285A2 2 0 0 1 21 6v12a2 2 0 0 1-3.029 1.715l-9.997-5.998a2 2 0 0 1-.003-3.432z"  />
  <path d="M3 20V4"  /></>),
  'queue-play': (<><path d="M3 5h.01"  />
  <path d="M3 12h.01"  />
  <path d="M3 19h.01"  />
  <path d="M8 5h13"  />
  <path d="M8 12h13"  />
  <path d="M8 19h13"  /></>),
  'check-square': (<><path d="M21 10.656V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.344"  />
  <path d="m9 11 3 3L22 4"  /></>),
  'locate': (<><line x1="2" x2="5" y1="12" y2="12"  />
  <line x1="19" x2="22" y1="12" y2="12"  />
  <line x1="12" x2="12" y1="2" y2="5"  />
  <line x1="12" x2="12" y1="19" y2="22"  />
  <circle cx="12" cy="12" r="7"  />
  <circle cx="12" cy="12" r="3"  /></>),
  'mixer': (<><path d="M10 8h4"  />
  <path d="M12 21v-9"  />
  <path d="M12 8V3"  />
  <path d="M17 16h4"  />
  <path d="M19 12V3"  />
  <path d="M19 21v-5"  />
  <path d="M3 14h4"  />
  <path d="M5 10V3"  />
  <path d="M5 21v-7"  /></>),
  'power': (<><path d="M10 10v4"  />
  <path d="M14 10v4"  />
  <path d="M22 14v-4"  />
  <path d="M6 10v4"  />
  <rect x="2" y="6" width="16" height="12" rx="2"  /></>),
  'toolbox': (<><path d="M16 12v4"  />
  <path d="M16 6V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"  />
  <path d="M17 6a2 2 0 0 1 1.414.586l3 3A2 2 0 0 1 22 11v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 .586-1.414l3-3A2 2 0 0 1 7 6z"  />
  <path d="M2 14h20"  />
  <path d="M8 12v4"  /></>),
  'auto-fix': (<><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z"  /></>),
  'broadcast': (<><path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5M19.1 4.9C23 8.8 23 15.1 19.1 19" stroke="currentColor" stroke-linecap="round" /><circle cx="12" cy="12" r="2" fill="currentColor" /></>),
  'sparkle': (<><path d="M11 3.2 12.8 8.7 18.3 10.5 12.8 12.3 11 17.8 9.2 12.3 3.7 10.5 9.2 8.7z"  />
      <path d="M17.6 14.6 18.5 17.2 21.1 18.1 18.5 19 17.6 21.6 16.7 19 14.1 18.1 16.7 17.2z"  /></>),
  'theme': (<><path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 .55.45 1 1 1h10c.55 0 1-.45 1-1V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z" /></>),
  'palette': (<><path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z"  />
  <circle cx="13.5" cy="6.5" r=".5" fill="currentColor"  />
  <circle cx="17.5" cy="10.5" r=".5" fill="currentColor"  />
  <circle cx="6.5" cy="12.5" r=".5" fill="currentColor"  />
  <circle cx="8.5" cy="7.5" r=".5" fill="currentColor"  /></>),
  'external': (<><path d="M15 3h6v6"  />
  <path d="M10 14 21 3"  />
  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"  /></>),
}

export interface IconProps {
  name: IconName | keyof typeof ALIAS | string
  size?: number
  strokeWidth?: number
  className?: string
  style?: React.CSSProperties
  title?: string
}

export function Icon({ name, size = 16, strokeWidth = 1.75, className, style, title }: IconProps) {
  const key = (ALIAS[name as string] ?? name) as IconName
  const body = BODY[key]
  if (!body) return null
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor"
      strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      className={className} style={style}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
    >
      {title ? <title>{title}</title> : null}
      {body}
    </svg>
  )
}

export default Icon
