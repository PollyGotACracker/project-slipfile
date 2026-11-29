import type { FileTransfer } from "@/types/file";

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_STORED_BYTES = 100 * 1024 * 1024;
const CHUNK_BYTES = 16 * 1024;
const BUFFER_BYTES = 256 * 1024;
const TIMEOUT_MS = 30000;

/** 수신 확인 바이트를 기준으로 완료 전 99%까지 표시하는 진행률. */
export function getFileProgress(file: Pick<FileTransfer, "status" | "size" | "bytes">) {
  if (file.status === "complete") return 100;
  if (file.size === 0) return 0;
  return Math.min(99, Math.floor(file.bytes / file.size * 100));
}

/** 사용자가 다운로드를 누른 파일을 수신 완료 후 한 번 저장하는 함수. */
export function downloadRequestedFiles(files: FileTransfer[], requestedIds: Set<string>) {
  for (const id of requestedIds) {
    const file = files.find((item) => item.id === id);
    if (!file || file.status === "failed" || file.status === "rejected") {
      requestedIds.delete(id);
      continue;
    }
    if (file.direction !== "incoming" || file.status !== "complete" || !file.url) continue;
    requestedIds.delete(id);
    const anchor = document.createElement("a");
    anchor.href = file.url;
    anchor.download = file.name;
    document.body.appendChild(anchor);
    try { anchor.click(); }
    finally { anchor.remove(); }
  }
}

const OUTGOING_STATUS_LABELS: Record<FileTransfer["status"], string> = {
  complete: "완료",
  sending: "전송 중",
  offered: "대기",
  rejected: "거절",
  failed: "실패",
  receiving: "수신 중",
};

/** 송신 파일별로 게스트 전송 상태와 평균 진행률을 집계하는 함수. */
export function getOutgoingFileGroups(files: FileTransfer[]) {
  const groups = new Map<string, FileTransfer[]>();
  for (const file of files) {
    if (file.direction !== "outgoing") continue;
    const group = groups.get(file.fileId);
    if (group) group.push(file);
    else groups.set(file.fileId, [file]);
  }
  return [...groups.values()].map((transfers) => {
    const file = transfers[0];
    const counts = new Map<string, number>();
    for (const transfer of transfers) {
      if (!transfer.peerId) continue;
      const label = OUTGOING_STATUS_LABELS[transfer.status];
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return {
      file,
      transfers,
      progress: Math.floor(transfers.reduce((total, transfer) => total + getFileProgress(transfer), 0) / transfers.length),
      isActive: transfers.some((transfer) => transfer.status === "sending"),
      statusLabel: Object.values(OUTGOING_STATUS_LABELS)
        .filter((label) => counts.has(label))
        .map((label) => `${label} ${counts.get(label)}명`)
        .join(" · ") || "게스트 연결 대기",
    };
  });
}

/** 파일 메타데이터의 크기와 식별자 검증. */
export function isFileOffer(value: unknown): value is { id: string; name: string; size: number } {
  return typeof value === "object" && value !== null &&
    "id" in value && typeof value.id === "string" && /^[a-f0-9-]{36}$/.test(value.id) &&
    "name" in value && typeof value.name === "string" && value.name.length > 0 && value.name.length <= 255 &&
    "size" in value && typeof value.size === "number" && Number.isSafeInteger(value.size) &&
    value.size >= 0 && value.size <= MAX_FILE_BYTES;
}

/** 경로 문자와 제어 문자를 제거한 다운로드 파일명. */
export function getSafeFileName(name: string) {
  return Array.from(name).filter((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
    .join("").replace(/[\\/:*?"<>|]/g, "_").slice(0, 255) || "file";
}

/** 연결 열림 또는 송신 버퍼 감소를 기다리는 함수. */
function waitForChannel(channel: RTCDataChannel, event: "open" | "bufferedamountlow", signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error("파일 전송 대기 시간이 초과되었습니다.")), TIMEOUT_MS);
    function finish(error?: Error) {
      clearTimeout(timer);
      channel.removeEventListener(event, handleReady);
      channel.removeEventListener("close", handleClose);
      channel.removeEventListener("error", handleClose);
      signal.removeEventListener("abort", handleClose);
      if (error) reject(error);
      else resolve();
    }
    function handleClose() { finish(new Error("파일 전송이 중단되었습니다.")); }
    function handleReady() {
      if (signal.aborted || channel.readyState === "closed" || channel.readyState === "closing") handleClose();
      else if (channel.readyState === "open" && (event === "open" || channel.bufferedAmount <= BUFFER_BYTES)) finish();
    }
    channel.addEventListener(event, handleReady);
    channel.addEventListener("close", handleClose);
    channel.addEventListener("error", handleClose);
    signal.addEventListener("abort", handleClose, { once: true });
    handleReady();
  });
}

/** 수락된 파일을 청크와 버퍼 한도에 맞춰 전송하는 함수. */
export async function sendFile(channel: RTCDataChannel, file: File, maxMessageSize: number, signal: AbortSignal) {
  await waitForChannel(channel, "open", signal);
  channel.bufferedAmountLowThreshold = BUFFER_BYTES;
  const chunkBytes = Math.min(CHUNK_BYTES, maxMessageSize || CHUNK_BYTES);
  if (chunkBytes < 3) throw new Error("파일 전송 메시지 크기가 너무 작습니다.");
  for (let offset = 0;offset < file.size;offset += chunkBytes) {
    if (channel.bufferedAmount > BUFFER_BYTES) await waitForChannel(channel, "bufferedamountlow", signal);
    const chunk = await file.slice(offset, offset + chunkBytes).arrayBuffer();
    if (signal.aborted || channel.readyState !== "open") throw new Error("파일 전송이 중단되었습니다.");
    channel.send(chunk);
  }
  if (channel.bufferedAmount > BUFFER_BYTES) await waitForChannel(channel, "bufferedamountlow", signal);
  if (signal.aborted || channel.readyState !== "open") throw new Error("파일 전송이 중단되었습니다.");
  channel.send("eof");
}

/** 수신 바이트를 검증하고 완성된 파일만 Blob으로 제공하는 함수. */
export function receiveFile(
  channel: RTCDataChannel,
  size: number,
  signal: AbortSignal,
  onProgress: (bytes: number) => void,
  onComplete: (blob: Blob) => void,
  onError: (error: Error) => void,
) {
  let chunks: ArrayBuffer[] = [];
  let bytes = 0;
  let isFinished = false;
  let timer: ReturnType<typeof setTimeout>;
  channel.binaryType = "arraybuffer";
  function resetTimer() {
    clearTimeout(timer);
    timer = setTimeout(() => fail(new Error("파일 수신 대기 시간이 초과되었습니다.")), TIMEOUT_MS);
  }
  function cleanup() {
    clearTimeout(timer);
    channel.removeEventListener("message", handleMessage);
    channel.removeEventListener("close", handleClose);
    channel.removeEventListener("error", handleClose);
    signal.removeEventListener("abort", handleClose);
    chunks = [];
  }
  function fail(error: Error) {
    if (isFinished) return;
    isFinished = true;
    cleanup();
    try { onError(error); }
    finally { channel.close(); }
  }
  function handleClose() { fail(new Error("파일 수신이 중단되었습니다.")); }
  function handleMessage({ data }: MessageEvent<unknown>) {
    if (isFinished) return;
    try {
      resetTimer();
      if (data instanceof ArrayBuffer) {
        if (data.byteLength === 0 || data.byteLength > CHUNK_BYTES || bytes + data.byteLength > size) {
          throw new Error("예정 크기를 초과하거나 잘못된 파일 데이터를 받았습니다.");
        }
        chunks.push(data);
        bytes += data.byteLength;
        onProgress(bytes);
      } else if (data === "eof" && bytes === size) {
        const blob = new Blob(chunks, { type: "application/octet-stream" });
        onComplete(blob);
        isFinished = true;
        cleanup();
      } else throw new Error("파일 데이터가 불완전합니다.");
    } catch (error) {
      fail(error instanceof Error ? error : new Error("파일 수신에 실패했습니다."));
    }
  }
  channel.addEventListener("message", handleMessage);
  channel.addEventListener("close", handleClose);
  channel.addEventListener("error", handleClose);
  signal.addEventListener("abort", handleClose, { once: true });
  resetTimer();
  if (signal.aborted || channel.readyState === "closed") handleClose();
}
