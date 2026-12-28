// Control messages are text frames. Binary frames use unmodified y-protocols.
export type RoomEvent =
  | { type: 'saved' | 'save-error'; id: number }
  | { type: 'title'; title: string }
  | { type: 'comments-changed' }
