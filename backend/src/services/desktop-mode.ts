export const localDesktop = process.env.JUEE_LOCAL_DESKTOP === 'true';
export const desktopControlDb = process.env.NODE_ENV === 'test' && process.env.JUEE_TEST_DESKTOP_CONTROL_DB || 'juee_desktop_control';
export const desktopBindingCollection = 'DesktopBinding';
export const legacyCloudBackupLimit = 8 * 1024 * 1024;
export const cloudBackupLimit = 64 * 1024 * 1024;
export const cloudArchiveSignature = 'JUEE-BACKUP-1\n';
export const noCloudBackup = 'none';

export type DesktopBackupManifest = { sha256: string; size: number; savedAt: string };

export type DesktopBinding = {
  _id: 'owner';
  cloudId: string;
  localId: string;
};

export type DesktopData = {
  _id: 'workspace';
  active?: string;
  previous?: string;
  pending?: { database: string; from: string; backup?: DesktopBackupManifest };
  lastBackup?: DesktopBackupManifest & { database: string };
  backupAttempt?: { database: string; sha256: string };
  automatic?: { database: string; cloudId: string; secret: string; lastError?: string };
  retailSync?: { database: string; cloudId: string; secret: string; scopes: { tenantId: string; branchId: string }[];
    restaurantScopes?: { tenantId: string; branchId: string }[];
    error?: 'connection' | 'permission' | 'conflict'; detail?: string; syncedAt?: Date };
};
