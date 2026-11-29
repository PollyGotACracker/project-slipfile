import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { FileRow } from "@/components/channel/FileRow";
import { useFileShare } from "@/components/channel/FileShareProvider";
import { getOutgoingFileGroups } from "@/lib/file-transfer";

export function HostFileList() {
  const { files, remove, isReady } = useFileShare();
  const fileGroups = getOutgoingFileGroups(files);
  if (!isReady && fileGroups.length === 0) return <p className="p-4 text-sm text-muted-foreground">파일 공유를 준비 중입니다…</p>;
  if (fileGroups.length === 0) return <p className="p-4 text-sm text-muted-foreground">공유할 파일을 선택하세요.</p>;
  return (
    <ScrollArea className="h-full">
      <div className="divide-y divide-border border-b border-border">
        {fileGroups.map(({ file, transfers, progress, isActive, statusLabel }) => (
          <FileRow
            key={file.fileId}
            fileName={file.name}
            sizeLabel={`${(file.size / 1024 / 1024).toFixed(2)} MiB`}
            progress={progress}
            isActive={isActive}
            statusLabel={statusLabel}
            actions={
              <Dialog>
                <DialogTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`${file.name} 삭제`} />}>
                  <X className="size-3.5" />
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>파일을 삭제하시겠어요?</DialogTitle>
                    <DialogDescription>
                      {file.name} 파일이 모든 참여자의 공유 목록에서 제거되고 진행 중인 전송이 중단됩니다.
                    </DialogDescription>
                  </DialogHeader>
                  <DialogFooter>
                    <DialogClose render={<Button variant="outline" />}>취소</DialogClose>
                    <DialogClose render={<Button variant="destructive" onClick={() => transfers.forEach((transfer) => remove(transfer.id))} />}>
                      삭제
                    </DialogClose>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            }
          />
        ))}
      </div>
    </ScrollArea>
  );
}
