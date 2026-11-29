/** 상대 참여자별 파일 전송 상태 */
export interface FileTransfer {
  id: string;
  fileId: string;
  peerId: string;
  peerName: string;
  name: string;
  size: number;
  direction: "outgoing" | "incoming";
  status:
    | "offered"
    | "sending"
    | "receiving"
    | "complete"
    | "rejected"
    | "failed";
  bytes: number;
  url?: string;
  error?: string;
}
