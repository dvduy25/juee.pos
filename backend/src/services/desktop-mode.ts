export const localDesktop = process.env.JUEE_LOCAL_DESKTOP === 'true';
export const desktopControlDb = process.env.NODE_ENV === 'test' && process.env.JUEE_TEST_DESKTOP_CONTROL_DB || 'juee_desktop_control';
export const desktopBindingCollection = 'DesktopBinding';
export const cloudBackupLimit = 8 * 1024 * 1024;
export const cloudArchiveSignature = 'JUEE-BACKUP-1\n';

export type DesktopBinding = {
  _id: 'owner';
  cloudId: string;
  localId: string;
};

export type DesktopData = {
  _id: 'workspace';
  active?: string;
  previous?: string;
  pending?: { database: string; from: string };
};
