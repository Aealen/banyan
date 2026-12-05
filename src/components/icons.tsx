/**
 * 图标 —— 路径取自 `原型/版衍-工作台.html` 的内联 SVG，保证线条粗细与
 * 断点观感一致；尺寸由 `.ic` 类（16px）按上下文覆盖。
 */
import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function classes(className?: string): string {
  return className ? `ic ${className}` : "ic";
}

const line = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

export function BrandIcon({ className, ...rest }: IconProps) {
  return (
    <svg
      className={classes(className)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      aria-hidden="true"
      {...rest}
    >
      <path d="M12 20.5V13c0-3.4-4.6-3.3-5.6-6.6M12 13c0-3.4 4.6-3.3 5.6-6.6" />
      <circle cx="6" cy="5" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="18" cy="5" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="12" cy="21.5" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function MenuIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} {...rest}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  );
}

export function PanelIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} {...rest}>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M14.5 5v14" />
    </svg>
  );
}

export function SearchIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} {...rest}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </svg>
  );
}

export function PageIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} {...rest}>
      <path d="M6.5 3.5h8l4 4v13h-12zM14.5 3.5v4h4M9.5 12h5.5m-5.5 3.5H15" />
    </svg>
  );
}

export function SheetIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} {...rest}>
      <path d="M6.5 3.5h8l4 4v13h-12zM14.5 3.5v4h4M9.5 12h6v5h-6zm0 2.5h6m-3-2.5v5" />
    </svg>
  );
}

export function NoteIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} {...rest}>
      <path d="M5 4h14v11l-5 5H5zM14 20v-5h5M8 8h8m-8 4h5" />
    </svg>
  );
}

export function FolderIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} {...rest}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

export function ChevronIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} {...rest}>
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

export function PlusIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} strokeWidth={1.8} {...rest}>
      <path d="M5 12h14m-7-7v14" />
    </svg>
  );
}

export function MinusIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} strokeWidth={1.8} {...rest}>
      <path d="M5 12h14" />
    </svg>
  );
}

export function UndoIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} {...rest}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h9a6 6 0 0 1 0 12h-3" />
    </svg>
  );
}

export function ArtboardIcon({ className, ...rest }: IconProps) {
  return (
    <svg className={classes(className)} {...line} strokeWidth={1.5} {...rest}>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M8 12h8m-4-4v8" />
    </svg>
  );
}

/** 按文件类型选图标：xlsx 用表格，其余用文档。 */
export function FileIcon({ type, ...rest }: IconProps & { type: string }) {
  return type === "xlsx" ? <SheetIcon {...rest} /> : <PageIcon {...rest} />;
}
