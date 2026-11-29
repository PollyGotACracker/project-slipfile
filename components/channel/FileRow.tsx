import type { ReactNode } from "react";
import { FileTypeIcon } from "@/components/channel/FileTypeIcon";

interface FileRowProps {
  fileName: string;
  sizeLabel: string;
  progress: number;
  isActive?: boolean;
  statusLabel?: string;
  actions?: ReactNode;
}

export function FileRow({
  fileName,
  sizeLabel,
  progress,
  isActive = false,
  statusLabel,
  actions,
}: FileRowProps) {
  return (
    <div className="min-w-0 space-y-2 px-2.5 py-2.5 transition-colors hover:bg-muted/40">
      <div className="flex min-w-0 items-start gap-2">
        <FileTypeIcon
          fileName={fileName}
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        />
        <p className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">{fileName}</p>
      </div>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            {sizeLabel}
          </span>
          {statusLabel && <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{statusLabel}</p>}
        </div>
        {actions && (
          <div className="flex shrink-0 items-center gap-1">{actions}</div>
        )}
      </div>
      <div
        role="progressbar"
        aria-label={`${fileName} 전송 진행률`}
        aria-valuenow={progress}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={
            isActive
              ? "h-full rounded-full bg-live-gradient transition-[width] duration-300 ease-out"
              : "h-full rounded-full bg-primary transition-[width] duration-300 ease-out"
          }
          style={{ width: `${progress}%` }}
        />
      </div>
    </div>
  );
}
