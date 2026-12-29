import { lazy } from 'react'

// Keep the collaborative editor and management screens off the initial
// sign-in, drive and read-only share paths. Both editor entry points reuse this module.
export const AdminPage = lazy(() => import('./admin/AdminPage.tsx'))
export const DocumentPage = lazy(() => import('./DocumentPage.tsx'))
export const PluginsPage = lazy(() => import('./PluginsPage.tsx'))
export const PluginGuidePage = lazy(() => import('./PluginGuidePage.tsx'))
export const SettingsPage = lazy(() => import('./settings/SettingsPage.tsx'))
