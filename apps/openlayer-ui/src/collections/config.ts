import { activeServer } from '@/lib/active-server'

const syncOrigin = activeServer().syncOrigin
if (!syncOrigin) throw new Error('Missing VITE_PUBLIC_SYNC_ORIGIN')
export const SYNC_ORIGIN: string = syncOrigin
