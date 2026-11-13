/**
 * 押した直後の「受け取りました」から、選択肢・完了・却下を押せるかどうかを決める。
 *
 * 押せなくするのは**送信中と受け取り済みの間だけ**。失敗(`failed`)は押し直せるよう戻す。
 * ここを「ack がある間はずっと押せない」にすると、1回失敗しただけでカードの操作が全部死ぬ
 * (2026-11-09 の 206f7818d で直した退行を、2026-11-10 に ack3-prod で踏んだ)。
 * 画面(client/ConfirmBoxView.tsx)から切り離して、単体テストで固定できるようにしてある。
 */
export interface OptionAckLike {
  status: "sending" | "ok" | "failed";
}

export function optionDisabledByAck(ack: OptionAckLike | undefined | null): boolean {
  return ack !== undefined && ack !== null && ack.status !== "failed";
}
