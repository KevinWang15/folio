import { lazy } from 'react'

// Keep the collaborative editor and management screens off the initial
// sign-in, drive and read-only share paths. Both editor entry points reuse this module.
export const AccessPage = lazy(() => import('./AccessPage.tsx'))
export const AuditPage = lazy(() => import('./AuditPage.tsx'))
export const DocumentPage = lazy(() => import('./DocumentPage.tsx'))
export const GroupsPage = lazy(() => import('./GroupsPage.tsx'))
export const OrgPage = lazy(() => import('./OrgPage.tsx'))
export const PluginsPage = lazy(() => import('./PluginsPage.tsx'))
export const SettingsPage = lazy(() => import('./SettingsPage.tsx'))
