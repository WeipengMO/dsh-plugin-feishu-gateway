export interface ChatMessageLike {
  role?: string
  content?: unknown
}

export function textOf(message: ChatMessageLike | null | undefined): string
export function humanText(text: string): string
export function humanTurns(messages: ChatMessageLike[] | null | undefined): string[]
export function generateReply(messages: ChatMessageLike[] | null | undefined, memoryToken?: string): string
