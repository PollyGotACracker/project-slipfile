"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createFileShare } from "@/lib/file-share";
import { downloadRequestedFiles } from "@/lib/file-transfer";
import type { FileTransfer } from "@/types/file";
import type { ParticipantSession } from "@/types/participant";

interface FileShareState {
  files: FileTransfer[];
  isReady: boolean;
  error: string | null;
  addFiles: (files: File[]) => void;
  download: (id: string) => void;
  remove: (id: string) => void;
}

const FileShareContext = createContext<FileShareState | null>(null);

/** 데스크톱과 모바일 파일 UI에서 공유하는 전송 상태. */
export function FileShareProvider({ channelId, session, isEnabled, children }: {
  channelId: string;
  session: ParticipantSession;
  isEnabled: boolean;
  children: ReactNode;
}) {
  const shareRef = useRef<ReturnType<typeof createFileShare> | null>(null);
  const requestedIdsRef = useRef(new Set<string>());
  const [files, setFiles] = useState<FileTransfer[]>([]);
  const [isReady, setIsReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isActive = true;
    const requestedIds = requestedIdsRef.current;
    if (!isEnabled) {
      queueMicrotask(() => {
        if (!isActive) return;
        setFiles([]);
        setIsReady(false);
        setError(null);
      });
      return () => { isActive = false; };
    }
    try {
      const share = createFileShare(channelId, session,
        (value) => {
          if (!isActive) return;
          setFiles(value);
          try { downloadRequestedFiles(value, requestedIds); }
          catch { setError("파일 저장을 시작하지 못했습니다. 다운로드를 다시 눌러 주세요."); }
        },
        (value) => { if (isActive) setIsReady(value); },
        (value) => {
          if (!isActive) return;
          requestedIds.clear();
          setError(value);
        });
      shareRef.current = share;
      return () => {
        isActive = false;
        shareRef.current = null;
        requestedIds.clear();
        share.close();
      };
    } catch (value) {
      queueMicrotask(() => {
        if (isActive) setError(value instanceof Error ? value.message : "파일 공유에 실패했습니다.");
      });
      return () => { isActive = false; };
    }
  }, [channelId, session, isEnabled]);

  function handleAddFiles(value: File[]) {
    setError(null);
    shareRef.current?.addFiles(value);
  }
  function handleDownload(id: string) {
    const file = files.find((item) => item.id === id);
    if (!file || file.direction !== "incoming") return;
    setError(null);
    if (file.status === "complete" && file.url) {
      requestedIdsRef.current.add(id);
      try { downloadRequestedFiles(files, requestedIdsRef.current); }
      catch { setError("파일 저장을 시작하지 못했습니다. 다운로드를 다시 눌러 주세요."); }
      return;
    }
    if (file.status !== "offered" || !isEnabled || !isReady ||
      files.some((item) => item.direction === "incoming" && item.status === "receiving")) return;
    requestedIdsRef.current.add(id);
    shareRef.current?.accept(id);
  }

  return <FileShareContext.Provider value={{
    files, isReady: isEnabled && isReady, error,
    addFiles: handleAddFiles, download: handleDownload,
    remove: (id) => shareRef.current?.remove(id),
  }}>{children}</FileShareContext.Provider>;
}

/** 현재 채널의 파일 전송 상태와 동작을 반환하는 Hook. */
export function useFileShare() {
  const state = useContext(FileShareContext);
  if (!state) throw new Error("파일 공유 Provider가 필요합니다.");
  return state;
}
