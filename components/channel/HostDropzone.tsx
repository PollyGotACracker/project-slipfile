"use client";

import { UploadCloud } from "lucide-react";
import { type DragEvent, useState } from "react";
import { HostFilePickerButton } from "@/components/channel/HostFilePickerButton";
import { useFileShare } from "@/components/channel/FileShareProvider";
import { cn } from "@/utils/utils";

interface HostDropzoneProps {
  className?: string;
}

export function HostDropzone({ className }: HostDropzoneProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const { addFiles, isReady } = useFileShare();

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragOver(true);
  }

  function handleDragLeave() {
    setIsDragOver(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragOver(false);
    if (isReady) addFiles(Array.from(event.dataTransfer.files));
  }

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors",
        isDragOver ? "border-primary bg-primary/5" : "border-border",
        className,
      )}
    >
      <div className="flex size-11 items-center justify-center rounded-full bg-muted">
        <UploadCloud className="size-5 text-muted-foreground" />
      </div>
      <div className="space-y-1">
        <p className="text-sm font-medium">파일을 여기에 끌어다 놓으세요</p>
        <p className="text-sm text-muted-foreground">
          또는 아래 버튼으로 선택하세요.
        </p>
      </div>
      <HostFilePickerButton />
    </div>
  );
}
