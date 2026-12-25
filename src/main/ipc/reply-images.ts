/** A picture pasted into a reply box is saved here (src/reply-images/reply-image.ts). */
import { ipcMain } from 'electron';
import * as path from 'path';

import { currentConfigDir } from '../../instance';
import { REPLY_IMAGES_DIRNAME, saveReplyImage } from '../../reply-images/reply-image';

export const registerReplyImagesIpc = (): void => {
  ipcMain.handle('save-reply-image', (_event, bytes: unknown) => saveReplyImage(path.join(currentConfigDir(), REPLY_IMAGES_DIRNAME), bytes));
};
