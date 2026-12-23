import { createClient } from "@/database/client";
import {
  getSafeFileName,
  isFileOffer,
  MAX_FILE_BYTES,
  MAX_STORED_BYTES,
  receiveFile,
  sendFile,
} from "@/lib/file-transfer";
import type { FileTransfer } from "@/types/file";
import type { ParticipantSession } from "@/types/participant";

interface FilePeer {
  pc: RTCPeerConnection;
  connectionId: string;
  name: string;
  abort: AbortController;
  control?: RTCDataChannel;
  timer?: ReturnType<typeof setTimeout>;
}

interface TransferTask {
  channel?: RTCDataChannel;
  abort: AbortController;
  timer: ReturnType<typeof setTimeout>;
  hasSentEnd?: boolean;
}

interface FileSignal {
  from: string;
  to: string;
  connectionId: string;
  description: RTCSessionDescriptionInit;
}

function isFileSignal(value: unknown): value is FileSignal {
  if (typeof value !== "object" || value === null) return false;
  return (
    "from" in value &&
    typeof value.from === "string" &&
    value.from.length <= 128 &&
    "to" in value &&
    typeof value.to === "string" &&
    value.to.length <= 128 &&
    "connectionId" in value &&
    typeof value.connectionId === "string" &&
    value.connectionId.length <= 128 &&
    "description" in value &&
    typeof value.description === "object" &&
    value.description !== null &&
    "type" in value.description &&
    (value.description.type === "offer" ||
      value.description.type === "answer") &&
    "sdp" in value.description &&
    typeof value.description.sdp === "string" &&
    value.description.sdp.length > 0 &&
    value.description.sdp.length <= 131072
  );
}

/** 참여자별 연결과 전송 허용을 관리하는 함수. 파일 청크 송수신은 별도 모듈 사용. */
export function createFileShare(
  channelId: string,
  session: ParticipantSession,
  onChange: (files: FileTransfer[]) => void,
  onReady: (isReady: boolean) => void,
  onError: (message: string) => void,
) {
  const supabase = createClient();
  const participantId = crypto.randomUUID();
  const channel = supabase.channel(`files:${channelId}`, {
    config: {
      presence: { key: participantId },
      broadcast: { ack: true, self: false },
    },
  });
  const peers = new Map<string, FilePeer>();
  const originals = new Map<string, File>();
  const transfers = new Map<string, FileTransfer>();
  const tasks = new Map<string, TransferTask>();
  const pendingOffers = new Map<string, FileSignal>();
  let isReady = false;
  let isClosed = false;
  let connectionId = crypto.randomUUID();
  let signalQueue = Promise.resolve();

  function publish() {
    if (!isClosed) onChange([...transfers.values()]);
  }

  function reportError(error: unknown) {
    if (!isClosed)
      onError(
        error instanceof Error ? error.message : "파일 공유에 실패했습니다.",
      );
  }

  function update(id: string, patch: Partial<FileTransfer>) {
    const transfer = transfers.get(id);
    if (transfer) {
      Object.assign(transfer, patch);
      publish();
    }
  }

  function stopTask(id: string) {
    const task = tasks.get(id);
    if (!task) return;
    tasks.delete(id);
    clearTimeout(task.timer);
    task.abort.abort();
    task.channel?.close();
  }

  function removeTransfer(id: string) {
    const transfer = transfers.get(id);
    if (!transfer) return;
    transfers.delete(id);
    stopTask(id);
    if (transfer.url) URL.revokeObjectURL(transfer.url);
    if (
      ![...transfers.values()].some((item) => item.fileId === transfer.fileId)
    )
      originals.delete(transfer.fileId);
    publish();
  }

  function fail(id: string, error: unknown) {
    if (!tasks.has(id)) return;
    const message = error instanceof Error ? error.message : "파일 전송 실패";
    const transfer = transfers.get(id);
    update(id, { status: "failed", error: message });
    if (transfer) {
      try {
        sendControl(transfer.peerId, { type: "cancel", id: transfer.fileId, error: message.slice(0, 500) });
      } catch {
        /* 종료된 연결에는 취소 응답을 전달할 수 없다. */
      }
    }
    stopTask(id);
  }

  function resetTaskTimer(id: string) {
    const task = tasks.get(id);
    if (!task) return;
    clearTimeout(task.timer);
    task.timer = setTimeout(
      () => fail(id, new Error("파일 전송 응답 시간이 초과되었습니다.")),
      30000,
    );
  }

  function startTask(id: string) {
    const task: TransferTask = {
      abort: new AbortController(),
      timer: setTimeout(
        () => fail(id, new Error("파일 전송 응답 시간이 초과되었습니다.")),
        30000,
      ),
    };
    tasks.set(id, task);
    return task;
  }

  function sendControl(peerId: string, message: object) {
    const control = peers.get(peerId)?.control;
    if (!isReady || control?.readyState !== "open")
      throw new Error("상대 참여자와 연결되지 않았습니다.");
    control.send(JSON.stringify(message));
  }

  function closePeer(peerId: string) {
    const peer = peers.get(peerId);
    if (!peer) return;
    peers.delete(peerId);
    if (!session.isHost && !isClosed) onReady(false);
    clearTimeout(peer.timer);
    for (const transfer of transfers.values()) {
      if (
        transfer.peerId !== peerId ||
        transfer.status === "complete" ||
        transfer.status === "rejected"
      )
        continue;
      update(transfer.id, {
        status: "failed",
        error: "상대 참여자와 연결이 끊겼습니다.",
      });
      stopTask(transfer.id);
    }
    peer.abort.abort();
    peer.control?.close();
    peer.pc.close();
    // 게스트가 Presence에 남아 있으면 sync가 다시 발생하지 않으므로 직접 재연결한다.
    // ponytail: 고정 3초 간격 무제한 재시도. 연결 불가 게스트가 문제가 되면 횟수 제한을 추가한다.
    if (session.isHost && !isClosed) setTimeout(handlePresenceSync, 3000);
  }

  function offerFile(peerId: string, fileId: string, file: File) {
    const id = `${peerId}:${fileId}`;
    // 연결이 끊겨 실패한 항목은 다시 제안한다.
    const existing = transfers.get(id);
    if (existing && existing.status !== "failed") return;
    sendControl(peerId, {
      type: "offer",
      id: fileId,
      name: getSafeFileName(file.name),
      size: file.size,
    });
    transfers.delete(`:${fileId}`);
    transfers.set(id, {
      id,
      fileId,
      peerId,
      peerName: peers.get(peerId)?.name ?? "참여자",
      name: getSafeFileName(file.name),
      size: file.size,
      bytes: 0,
      direction: "outgoing",
      status: "offered",
    });
    publish();
  }

  function handleControl(peerId: string, data: unknown) {
    if (typeof data !== "string" || data.length > 2048) return;
    try {
      const message: unknown = JSON.parse(data);
      if (
        typeof message !== "object" ||
        message === null ||
        !("type" in message) ||
        !("id" in message) ||
        typeof message.id !== "string"
      )
        return;
      if (message.type === "files-ready") {
        if (!session.isHost && peers.get(peerId)?.control?.readyState === "open") onReady(true);
        return;
      }
      const id = `${peerId}:${message.id}`;
      const transfer = transfers.get(id);
      if (message.type === "offer") {
        if (session.isHost || !isFileOffer(message) || (transfer && transfer.status !== "failed")) return;
        if (!transfer && transfers.size >= 64) {
          sendControl(peerId, { type: "reject", id: message.id });
          return;
        }
        transfers.set(id, {
          id,
          fileId: message.id,
          peerId,
          peerName: peers.get(peerId)?.name ?? "참여자",
          name: getSafeFileName(message.name),
          size: message.size,
          bytes: 0,
          direction: "incoming",
          status: "offered",
        });
        publish();
      } else if (!transfer) return;
      else if (
        message.type === "accept" &&
        transfer.direction === "outgoing" &&
        transfer.status === "offered"
      ) {
        const file = originals.get(transfer.fileId);
        const peer = peers.get(peerId);
        if (!file || !peer) return;
        const task = startTask(id);
        update(id, { status: "sending" });
        try {
          task.channel = peer.pc.createDataChannel(`file:${transfer.fileId}`, {
            ordered: true,
          });
          task.channel.addEventListener("close", () =>
            fail(id, new Error("파일 전송 연결이 종료되었습니다.")),
          );
          task.channel.addEventListener("error", () =>
            fail(id, new Error("파일 전송 연결 오류")),
          );
          void sendFile(
            task.channel,
            file,
            peer.pc.sctp?.maxMessageSize ?? 16384,
            task.abort.signal,
          )
            .then(() => {
              task.hasSentEnd = true;
              resetTaskTimer(id);
            })
            .catch((error: unknown) => fail(id, error));
        } catch (error) {
          fail(id, error);
        }
      } else if (
        message.type === "reject" &&
        transfer.direction === "outgoing" &&
        transfer.status === "offered"
      ) {
        update(id, { status: "rejected" });
      } else if (
        message.type === "progress" &&
        transfer.direction === "outgoing" &&
        transfer.status === "sending" &&
        "bytes" in message &&
        typeof message.bytes === "number" &&
        Number.isSafeInteger(message.bytes) &&
        message.bytes >= transfer.bytes &&
        message.bytes <= transfer.size
      ) {
        resetTaskTimer(id);
        update(id, { bytes: message.bytes });
      } else if (
        message.type === "complete" &&
        transfer.direction === "outgoing" &&
        transfer.status === "sending" &&
        tasks.get(id)?.hasSentEnd
      ) {
        update(id, { status: "complete", bytes: transfer.size });
        stopTask(id);
      } else if (
        (message.type === "remove" ||
          (message.type === "cancel" && transfer.status !== "complete")) &&
        transfer.direction === "incoming"
      ) {
        removeTransfer(id);
      } else if (message.type === "cancel" && transfer.status !== "complete") {
        const error = "error" in message && typeof message.error === "string" &&
          message.error.length > 0 && message.error.length <= 500
          ? message.error : "파일 전송이 중단되었습니다.";
        // 채널 종료로 파생된 오류가 먼저 도착해도 최초의 구체적인 실패 원인을 보존한다.
        if (transfer.status === "failed" && transfer.error !== "파일 수신이 중단되었습니다." &&
          transfer.error !== "파일 전송 연결이 종료되었습니다.") return;
        update(id, {
          status: "failed",
          error,
        });
        stopTask(id);
      }
    } catch (error) {
      reportError(error);
    }
  }
  function attachControl(
    peerId: string,
    peer: FilePeer,
    control: RTCDataChannel,
  ) {
    if (peer.control) {
      control.close();
      return;
    }
    peer.control = control;
    function handleOpen() {
      clearTimeout(peer.timer);
      for (const [fileId, file] of originals) {
        try {
          offerFile(peerId, fileId, file);
        } catch (error) {
          reportError(error);
        }
      }
      // 같은 ordered 채널에서 파일 제안 뒤에 보내 빈 목록도 수신 완료와 구분한다.
      if (session.isHost) sendControl(peerId, { type: "files-ready", id: "" });
    }
    control.onopen = handleOpen;
    control.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (peers.get(peerId) === peer) handleControl(peerId, data);
    };
    control.onclose = () => {
      if (peers.get(peerId) === peer) closePeer(peerId);
    };
    control.onerror = () => {
      if (peers.get(peerId) === peer) closePeer(peerId);
    };
    if (control.readyState === "open") handleOpen();
  }

  function handleFileChannel(peerId: string, dataChannel: RTCDataChannel) {
    const id = `${peerId}:${dataChannel.label.slice(5)}`;
    const transfer = transfers.get(id);
    const task = tasks.get(id);
    if (
      !dataChannel.label.startsWith("file:") ||
      !transfer ||
      !task ||
      task.channel ||
      transfer.direction !== "incoming" ||
      transfer.status !== "receiving" ||
      !dataChannel.ordered ||
      dataChannel.maxRetransmits !== null ||
      dataChannel.maxPacketLifeTime !== null
    ) {
      dataChannel.close();
      return;
    }
    task.channel = dataChannel;
    let lastPercent = -1;
    let lastAcknowledgedAt = 0;
    receiveFile(
      dataChannel,
      transfer.size,
      task.abort.signal,
      (bytes) => {
        const percent = Math.floor((bytes / transfer.size) * 100);
        resetTaskTimer(id);
        // 느린 전송에서도 상대의 응답 대기가 만료되지 않도록 수신 확인을 보낸다.
        if (
          percent !== lastPercent ||
          Date.now() - lastAcknowledgedAt >= 5000
        ) {
          lastPercent = percent;
          lastAcknowledgedAt = Date.now();
          update(id, { bytes });
          sendControl(peerId, { type: "progress", id: transfer.fileId, bytes });
        }
      },
      (blob) => {
        const url = URL.createObjectURL(blob);
        try {
          sendControl(peerId, { type: "complete", id: transfer.fileId });
        } catch (error) {
          URL.revokeObjectURL(url);
          throw error;
        }
        update(id, { status: "complete", bytes: transfer.size, url });
        // 완료 응답은 제어 채널로 보내므로 송신자가 파일 채널을 닫는다.
        tasks.delete(id);
        clearTimeout(task.timer);
      },
      (error) => fail(id, error),
    );
  }

  function createPeer(peerId: string, connectionId: string, name: string) {
    closePeer(peerId);
    const peer: FilePeer = {
      pc: new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      }),
      connectionId,
      name,
      abort: new AbortController(),
    };
    peers.set(peerId, peer);
    peer.timer = setTimeout(() => {
      if (peers.get(peerId) !== peer) return;
      closePeer(peerId);
      reportError(new Error(`${name} 파일 연결 시간이 초과되었습니다.`));
    }, 30000);
    peer.pc.onconnectionstatechange = () => {
      if (peers.get(peerId) === peer && peer.pc.connectionState === "failed") {
        closePeer(peerId);
        reportError(new Error(`${name} 파일 연결에 실패했습니다.`));
      }
    };
    peer.pc.ondatachannel = ({ channel: dataChannel }) => {
      if (peers.get(peerId) !== peer) {
        dataChannel.close();
        return;
      }
      if (dataChannel.label === "file-control")
        attachControl(peerId, peer, dataChannel);
      else handleFileChannel(peerId, dataChannel);
    };
    return peer;
  }

  async function sendDescription(peerId: string, peer: FilePeer) {
    await peer.pc.setLocalDescription();
    // 기존 화면 공유처럼 ICE 후보를 SDP에 포함해 별도 후보 큐를 생략한다.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => finish(new Error("파일 연결 주소 수집 시간이 초과되었습니다.")),
        10000,
      );
      function finish(error?: Error) {
        clearTimeout(timer);
        peer.pc.removeEventListener("icegatheringstatechange", handleChange);
        peer.abort.signal.removeEventListener("abort", handleAbort);
        if (error) reject(error);
        else resolve();
      }
      function handleChange() {
        if (peer.pc.iceGatheringState === "complete") finish();
      }
      function handleAbort() {
        finish(new Error("파일 연결이 종료되었습니다."));
      }
      peer.pc.addEventListener("icegatheringstatechange", handleChange);
      peer.abort.signal.addEventListener("abort", handleAbort, { once: true });
      if (peer.abort.signal.aborted) handleAbort();
      else handleChange();
    });
    if (isClosed || !isReady || peers.get(peerId) !== peer) return;
    const result = await channel.send({
      type: "broadcast",
      event: "file-signal",
      payload: {
        from: participantId,
        to: peerId,
        connectionId: peer.connectionId,
        description: peer.pc.localDescription?.toJSON(),
      },
    });
    if (result !== "ok") throw new Error("파일 연결 정보 전송에 실패했습니다.");
  }

  function getParticipants() {
    const participants = new Map<
      string,
      { isHost: boolean; nickname: string; connectionId: string }
    >();
    for (const [id, entries] of Object.entries(
      channel.presenceState<{
        isHost: unknown;
        nickname: unknown;
        connectionId: unknown;
      }>(),
    )) {
      for (const entry of entries) {
        if (
          typeof entry.isHost === "boolean" &&
          typeof entry.nickname === "string" &&
          entry.nickname.length > 0 &&
          entry.nickname.length <= 20 &&
          typeof entry.connectionId === "string" &&
          entry.connectionId.length <= 128
        ) {
          participants.set(id, {
            isHost: entry.isHost,
            nickname: entry.nickname,
            connectionId: entry.connectionId,
          });
        }
      }
    }
    return participants;
  }

  function enqueueSignal(signal: FileSignal) {
    signalQueue = signalQueue
      .then(async () => {
        if (isClosed || !isReady) return;
        const participant = getParticipants().get(signal.from);
        if (!participant || participant.isHost === session.isHost) return;
        let peer = peers.get(signal.from);
        if (session.isHost) {
          if (
            signal.description.type !== "answer" ||
            !peer ||
            peer.connectionId !== signal.connectionId ||
            peer.pc.signalingState !== "have-local-offer"
          )
            return;
        } else {
          if (
            signal.description.type !== "offer" ||
            participant.connectionId !== signal.connectionId
          )
            return;
          // 같은 connectionId라도 SDP가 다르면 호스트의 재연결 요청이다.
          if (peer?.connectionId === signal.connectionId &&
            peer.pc.remoteDescription?.sdp === signal.description.sdp) return;
          peer = createPeer(
            signal.from,
            signal.connectionId,
            participant.nickname,
          );
        }
        try {
          await peer.pc.setRemoteDescription(signal.description);
          if (!session.isHost) await sendDescription(signal.from, peer);
        } catch (error) {
          closePeer(signal.from);
          throw error;
        }
      })
      .catch(reportError);
  }

  /** 현재 Presence 참여자에 맞춰 전송 항목과 연결을 정리하는 콜백. */
  function handlePresenceSync() {
    if (!isReady || isClosed) return;
    const participants = getParticipants();
    if (session.isHost) {
      for (const transfer of transfers.values()) {
        if (transfer.direction !== "outgoing" || !transfer.peerId || participants.has(transfer.peerId)) continue;
        transfers.delete(transfer.id);
        stopTask(transfer.id);
        if (![...transfers.values()].some((item) => item.fileId === transfer.fileId)) {
          const id = `:${transfer.fileId}`;
          transfers.set(id, {
            ...transfer,
            id,
            peerId: "",
            peerName: "게스트 연결 대기",
            status: "offered",
            bytes: 0,
            error: undefined,
          });
        }
      }
      publish();
    }
    for (const id of peers.keys()) {
      const participant = participants.get(id);
      if (
        !participant ||
        participant.isHost === session.isHost ||
        (!session.isHost &&
          participant.connectionId !== peers.get(id)?.connectionId)
      )
        closePeer(id);
    }
    // 현재 연결 대상은 호스트와 게스트. 게스트 간 확장 시 이 정책과 offer 역할만 변경한다.
    if (session.isHost) {
      for (const [id, participant] of participants) {
        if (id === participantId || participant.isHost || peers.has(id))
          continue;
        const peer = createPeer(id, connectionId, participant.nickname);
        attachControl(
          id,
          peer,
          peer.pc.createDataChannel("file-control", { ordered: true }),
        );
        void sendDescription(id, peer).catch((error: unknown) => {
          if (peers.get(id) !== peer) return;
          closePeer(id);
          reportError(error);
        });
      }
    }
    for (const [id, offer] of pendingOffers) {
      // Presence 갱신보다 먼저 도착한 offer는 다음 sync까지 보관한다.
      if (participants.get(id)?.connectionId !== offer.connectionId) continue;
      pendingOffers.delete(id);
      enqueueSignal(offer);
    }
  }
  channel
    .on("presence", { event: "sync" }, handlePresenceSync)
    .on("broadcast", { event: "file-signal" }, ({ payload }) => {
      if (!isFileSignal(payload) || payload.to !== participantId) return;
      if (!session.isHost && payload.description.type === "offer") {
        if (pendingOffers.size >= 32) return;
        pendingOffers.set(payload.from, payload);
        handlePresenceSync();
      } else enqueueSignal(payload);
    })
    .subscribe(async (status) => {
      if (isClosed) return;
      isReady = false;
      onReady(false);
      if (status !== "SUBSCRIBED") {
        for (const id of peers.keys()) closePeer(id);
        reportError(new Error(`파일 공유 연결 상태: ${status}`));
        return;
      }
      try {
        connectionId = crypto.randomUUID();
        const result = await channel.track({
          isHost: session.isHost,
          nickname: session.nickname,
          connectionId,
        });
        if (result !== "ok")
          throw new Error("파일 공유 참여자 등록에 실패했습니다.");
        if (isClosed) return;
        isReady = true;
        if (session.isHost) onReady(true);
        handlePresenceSync();
      } catch (error) {
        reportError(error);
      }
    });

  return {
    addFiles(files: File[]) {
      if (!session.isHost || !isReady || isClosed) return;
      for (const file of files) {
        const storedBytes = [...originals.values()].reduce(
          (total, original) => total + original.size,
          0,
        );
        if (
          file.size > MAX_FILE_BYTES ||
          file.size + storedBytes > MAX_STORED_BYTES ||
          originals.size >= 32
        ) {
          reportError(
            new Error(
              "파일당 50 MiB, 총 보관 100 MiB, 최대 32개까지 공유할 수 있습니다.",
            ),
          );
          continue;
        }
        const fileId = crypto.randomUUID();
        originals.set(fileId, file);
        transfers.set(`:${fileId}`, {
          id: `:${fileId}`,
          fileId,
          peerId: "",
          peerName: "게스트 연결 대기",
          name: getSafeFileName(file.name),
          size: file.size,
          bytes: 0,
          direction: "outgoing",
          status: "offered",
        });
        for (const [peerId, peer] of peers) {
          if (peer.control?.readyState === "open") {
            try {
              offerFile(peerId, fileId, file);
            } catch (error) {
              reportError(error);
            }
          }
        }
      }
      publish();
    },
    accept(id: string) {
      const transfer = transfers.get(id);
      if (
        !transfer ||
        transfer.direction !== "incoming" ||
        transfer.status !== "offered"
      )
        return;
      const storedBytes = [...transfers.values()]
        .filter(
          (item) =>
            item.direction === "incoming" &&
            (item.status === "complete" || item.status === "receiving"),
        )
        .reduce((total, item) => total + item.size, 0);
      if (tasks.size > 0 || storedBytes + transfer.size > MAX_STORED_BYTES) {
        reportError(
          new Error(
            "한 번에 하나씩 수신할 수 있습니다. 총 보관 한도는 100 MiB입니다.",
          ),
        );
        return;
      }
      startTask(id);
      update(id, { status: "receiving" });
      try {
        sendControl(transfer.peerId, { type: "accept", id: transfer.fileId });
      } catch (error) {
        fail(id, error);
      }
    },
    reject(id: string) {
      const transfer = transfers.get(id);
      if (
        !transfer ||
        transfer.direction !== "incoming" ||
        transfer.status !== "offered"
      )
        return;
      try {
        sendControl(transfer.peerId, { type: "reject", id: transfer.fileId });
        update(id, { status: "rejected" });
      } catch (error) {
        reportError(error);
      }
    },
    remove(id: string) {
      const transfer = transfers.get(id);
      if (!transfer) return;
      if (
        transfer.peerId &&
        (transfer.direction === "outgoing" || transfer.status !== "complete")
      ) {
        try {
          sendControl(transfer.peerId, {
            type: transfer.direction === "outgoing" ? "remove" : "cancel",
            id: transfer.fileId,
          });
        } catch (error) {
          reportError(error);
        }
      }
      removeTransfer(id);
    },
    close() {
      isClosed = true;
      isReady = false;
      for (const id of peers.keys()) closePeer(id);
      for (const id of tasks.keys()) stopTask(id);
      for (const transfer of transfers.values())
        if (transfer.url) URL.revokeObjectURL(transfer.url);
      transfers.clear();
      originals.clear();
      pendingOffers.clear();
      void supabase
        .removeChannel(channel)
        .then((result) => {
          if (result !== "ok")
            console.error("파일 공유 채널 해제에 실패했습니다.");
        })
        .catch(() => console.error("파일 공유 채널 해제에 실패했습니다."));
    },
  };
}
