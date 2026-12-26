// Shared by the sidebar, document menu, Home and space pages.
export const newPageKey = (spaceId: string, parentId?: string) => `new-page:${spaceId}:${parentId ?? ''}`
export const documentMenuKey = (id: string) => `document-menu:${id}`
export const favoriteKey = (id: string) => `favorite:${id}`
