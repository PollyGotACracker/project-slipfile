import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { FileRow } from "@/components/channel/FileRow";
import { useFileShare } from "@/components/channel/FileShareProvider";
import { getFileProgress } from "@/lib/file-transfer";

export function IncomingFileList() {
  const { files, download, isReady } = useFileShare();
  const incomingFiles = files.filter((file) => file.direction === "incoming");
  const isReceiving = incomingFiles.some((file) => file.status === "receiving");
  if (!isReady && incomingFiles.length === 0)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        공유 파일을 준비 중입니다.
      </p>
    );
  if (isReady && incomingFiles.length === 0)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        아직 공유된 파일이 없습니다.
      </p>
    );
  return (
    <ScrollArea className="h-full">
      <div className="divide-y divide-border border-b border-border">
        {incomingFiles.map((file) => (
          <FileRow
            key={file.id}
            fileName={file.name}
            sizeLabel={`${(file.size / 1024 / 1024).toFixed(2)} MiB`}
            progress={getFileProgress(file)}
            isActive={file.status === "receiving"}
            statusLabel={
              file.error ??
              (file.status === "complete"
                ? "다운로드 가능"
                : file.status === "receiving"
                  ? "다운로드 중"
                  : "다운로드 대기")
            }
            actions={
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={`${file.name} 다운로드`}
                disabled={
                  file.status !== "complete" &&
                  (!isReady || isReceiving || file.status !== "offered")
                }
                onClick={() => download(file.id)}
              >
                <Download className="size-3.5" />
              </Button>
            }
          />
        ))}
      </div>
    </ScrollArea>
  );
}
