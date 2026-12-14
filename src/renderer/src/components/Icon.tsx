interface Props {
  name:
    | 'home'
    | 'live'
    | 'star'
    | 'settings'
    | 'search'
    | 'play'
    | 'continue'
    | 'refresh'
    | 'left'
    | 'right'
    | 'close'
    | 'min'
    | 'max'
    | 'restore'
    | 'pin'
    | 'layers'
    | 'trash'
    | 'check'
    | 'download'
    | 'folder'
    | 'plus'
    | 'edit'
    | 'copy'
    | 'chat'
    | 'power'
    | 'list'
    | 'grid'
    | 'qr'
    | 'douban'
  size?: number
}

/** 统一 1.75 描边的线性图标，24 网格：几何、圆角、少细节，跟侧栏字重配得上 */
export function Icon({ name, size = 16 }: Props): JSX.Element {
  const p = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  }
  switch (name) {
    case 'home':
      return (
        <svg {...p}>
          <path d="M4 10.4 12 4l8 6.4v9a1.6 1.6 0 0 1-1.6 1.6H5.6A1.6 1.6 0 0 1 4 19.4z" />
          <path d="M9.4 21v-6.2h5.2V21" />
        </svg>
      )
    case 'continue':
      return (
        <svg {...p}>
          <circle cx="12" cy="12" r="8.6" />
          <path d="M10.3 9 15 12l-4.7 3z" />
        </svg>
      )
    case 'live':
      return (
        <svg {...p}>
          <rect x="3.2" y="6.8" width="17.6" height="12.8" rx="3" />
          <path d="M8.4 3.4 12 6l3.6-2.6" />
          <circle cx="12" cy="13.2" r="2.3" />
        </svg>
      )
    case 'star':
      return (
        <svg {...p}>
          <path d="M12 3.7l2.5 5.1 5.6.8-4.1 4 1 5.6-5-2.7-5 2.7 1-5.6-4.1-4 5.6-.8z" />
        </svg>
      )
    case 'settings':
      return (
        <svg {...p}>
          <path d="M3.6 7.4h8.2M17.4 7.4h3" />
          <path d="M3.6 16.6h3M12.2 16.6h8.2" />
          <circle cx="14.6" cy="7.4" r="2.5" />
          <circle cx="9.4" cy="16.6" r="2.5" />
        </svg>
      )
    case 'list':
      return (
        <svg {...p}>
          <path d="M4 6.5h16M4 12h16M4 17.5h16" />
        </svg>
      )
    case 'grid':
      return (
        <svg {...p}>
          <rect x="4" y="4" width="7" height="7" rx="1.8" />
          <rect x="13" y="4" width="7" height="7" rx="1.8" />
          <rect x="4" y="13" width="7" height="7" rx="1.8" />
          <rect x="13" y="13" width="7" height="7" rx="1.8" />
        </svg>
      )
    case 'search':
      return (
        <svg {...p}>
          <circle cx="11" cy="11" r="6.5" />
          <path d="m16 16 4 4" />
        </svg>
      )
    case 'play':
      return (
        <svg {...p} fill="currentColor" stroke="none">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      )
    case 'douban':
      // 豆瓣绿方框 + 中间一颗「豆」：上帽、下弧、两撇点
      return (
        <svg {...p}>
          <rect x="3.6" y="3.6" width="16.8" height="16.8" rx="4.2" />
          <path d="M9 10.2c0-1.3 1.35-2.2 3-2.2s3 .9 3 2.2" />
          <path d="M9 13.1c.5 2.1 1.6 3.3 3 3.3s2.5-1.2 3-3.3" />
        </svg>
      )
    case 'refresh':
      return (
        <svg {...p}>
          <path d="M20 11a8 8 0 1 0-2.3 6" />
          <path d="M20 5v6h-6" />
        </svg>
      )
    case 'left':
      return (
        <svg {...p}>
          <path d="m14 5-7 7 7 7" />
        </svg>
      )
    case 'right':
      return (
        <svg {...p}>
          <path d="m10 5 7 7-7 7" />
        </svg>
      )
    case 'close':
      return (
        <svg {...p}>
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      )
    case 'min':
      return (
        <svg {...p}>
          <path d="M5 12h14" />
        </svg>
      )
    case 'max':
      return (
        <svg {...p}>
          <rect x="5" y="5" width="14" height="14" rx="1.5" />
        </svg>
      )
    case 'restore':
      return (
        <svg {...p}>
          <rect x="4" y="8" width="12" height="12" rx="1.5" />
          <path d="M8 8V5h11v11h-3" />
        </svg>
      )
    case 'pin':
      // 斜着的图钉（参考实物轮廓：圆角帽 + 收腰的钉身 + 长针），比竖版更有辨识度
      return (
        <svg {...p}>
          <g transform="rotate(38 12 12)">
            <rect x="8.6" y="2.9" width="6.8" height="3.4" rx="1.7" />
            <path d="M9.6 6.3h4.8l1.2 4.7H8.4z" />
            <path d="M12 11v9.6" />
          </g>
        </svg>
      )
    case 'layers':
      return (
        <svg {...p}>
          <path d="m12 3 8 4.5-8 4.5-8-4.5z" />
          <path d="m4 12 8 4.5 8-4.5M4 16.5 12 21l8-4.5" />
        </svg>
      )
    case 'qr':
      return (
        <svg {...p}>
          <rect x="4" y="4" width="6" height="6" rx="1.2" />
          <rect x="14" y="4" width="6" height="6" rx="1.2" />
          <rect x="4" y="14" width="6" height="6" rx="1.2" />
          <path d="M14 14h2.6v2.6H14zM18.4 18.4h1.6v1.6h-1.6zM14 18.4h1.6" />
        </svg>
      )
    case 'trash':
      return (
        <svg {...p}>
          <path d="M4 7h16M9 7V4.5h6V7M6 7l1 13h10l1-13" />
          <path d="M10 11v6M14 11v6" />
        </svg>
      )
    case 'check':
      return (
        <svg {...p}>
          <path d="m5 12.5 4.5 4.5L19 7" />
        </svg>
      )
    case 'download':
      return (
        <svg {...p}>
          <path d="M12 4v10.5" />
          <path d="m7.5 11 4.5 4.5 4.5-4.5" />
          <path d="M5 19.5h14" />
        </svg>
      )
    case 'folder':
      return (
        <svg {...p}>
          <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h8.5A1.5 1.5 0 0 1 21 10v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z" />
        </svg>
      )
    case 'plus':
      return (
        <svg {...p}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      )
    case 'edit':
      return (
        <svg {...p}>
          <path d="M4 20h4l10.5-10.5a2.12 2.12 0 0 0-3-3L5 17z" />
          <path d="M13.5 6.5 17.5 10.5" />
        </svg>
      )
    case 'copy':
      return (
        <svg {...p}>
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path d="M15 5.5A1.5 1.5 0 0 0 13.5 4H5.5A1.5 1.5 0 0 0 4 5.5v8A1.5 1.5 0 0 0 5.5 15" />
        </svg>
      )
    case 'chat':
      return (
        <svg {...p}>
          <path d="M20 12a7.5 7.5 0 0 1-7.5 7.5H8L4 22v-4.4A7.5 7.5 0 0 1 12.5 4.5 7.5 7.5 0 0 1 20 12z" />
          <path d="M9 11h6M9 14.5h4" />
        </svg>
      )
    case 'power':
      return (
        <svg {...p}>
          <path d="M12 3.5v7.5" />
          <path d="M7.2 6.4a7.5 7.5 0 1 0 9.6 0" />
        </svg>
      )
    default:
      return <svg {...p} />
  }
}
