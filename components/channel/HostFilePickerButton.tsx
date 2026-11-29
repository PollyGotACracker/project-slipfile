"use client";

import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { useFileShare } from "@/components/channel/FileShareProvider";

interface HostFilePickerButtonProps {
  className?: string;
}

/** 파일 선택 다이얼로그를 여는 버튼.
 * 호스트 화면 공유 영역과 모바일 파일 카드에서 공용으로 사용한다.
 * */
export function HostFilePickerButton({ className }: HostFilePickerButtonProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const { addFiles, isReady } = useFileShare();

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className={className}
        disabled={!isReady}
        onClick={() => inputRef.current?.click()}
      >
        파일 선택
      </Button>
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        aria-label="공유할 파일 선택"
        disabled={!isReady}
        multiple
        className="sr-only"
        onChange={(event) => {
          addFiles(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
    </>
  );
}
