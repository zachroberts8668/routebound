// The words of the data folder's maintenance start (server/lib/maintenanceapi.mjs – both desktop shells): the data-move
// window, its errors, "stop the move?", and the question when the data folder is missing. `t` is textsFor() of
// electron/texts.mjs (the page's dictionaries; scripts/extract-i18n.mjs collects the t() calls here).
import { sizeText } from './sizes.mjs';

/** The data-move window's words (electron/maintenance.html). */
export function moveWords(t) {
  return {
    title: t('move.title', 'Moving your Routebound data'),
    fromTo: t('move.fromTo', 'From {from} to {to}'),
    plan: t('move.plan', 'Counting your files …'),
    copy: t('move.copy', 'Copying – {done} of {total}'),
    verify: t('move.verify', 'Checking every copy against its original – {done} of {total}'),
    finish: t('move.finish', 'Switching over …'),
    keepOpen: t('move.keepOpen', 'Keep Routebound open until this is done. Your data stays in the old folder until every copy has been checked.'),
    cancel: t('common.cancel', 'Cancel'),
    retry: t('move.retry', 'Try again'),
    keepOld: t('move.keepOld', 'Keep the old folder'),
    failed: t('move.failed', 'The move didn’t finish'),
    failedNote: t('move.failedNote', 'Nothing is lost – Routebound still uses the old folder until a move has finished and been checked.'),
    done: t('move.done', 'Done – Routebound now starts from the new folder.'),
  };
}

/** The question before a move is called off (Cancel, or closing the window): [stop, go on], go on the default. */
export function stopWords(t) {
  return {
    stop: t('move.stop', 'Stop the move'),
    goOn: t('move.goOn', 'Keep copying'),
    stopTitle: t('move.stopTitle', 'Stop moving your data?'),
    stopText: t('move.stopText', 'Your data stays in the old folder, and what was copied so far is removed again.'),
  };
}

/** Why a move failed, for the player (server/lib/datamove.mjs moveError codes). */
export function moveErrorText(t, e, lang) {
  switch (e?.code) {
    case 'space': return t('move.errSpace', 'There isn’t enough free space on that drive: {need} needed, {free} free.')
      .replace('{need}', sizeText(e.need, lang)).replace('{free}', sizeText(e.free, lang));
    case 'access': return t('move.errAccess', 'Routebound isn’t allowed to write to that folder. Pick another one in Settings › Games › Storage.');
    case 'tooBig': return t('move.errTooBig', 'That drive can’t hold files over 4 GB (it is formatted as FAT32) – and a 3DS game is that big. Pick another drive, or format it as exFAT or NTFS.');
    case 'link': return t('move.errLink', 'A link inside the data folder ({file}) couldn’t be made again in the new place, so nothing was switched. Pick a folder on a drive that allows links (NTFS, APFS), or remove the link first.').replace('{file}', String(e.file || ''));
    case 'gone': return t('move.errGone', 'The drive or folder went away while copying – is the drive still plugged in?');
    case 'verify': return t('move.errVerify', 'Some copies weren’t the same as their originals. The drive may be failing – try another one.');
    case 'fromGone': return t('move.errFromGone', 'Routebound can’t find its current data folder.');
    default: return t('move.errOther', 'Something went wrong while copying ({code}).').replace('{code}', String(e?.sys || e?.code || e?.message || 'error').slice(0, 60));
  }
}

/**
 * The question when the data folder isn't there: its title, text and the three choices. `dir` null: the pointer itself
 * can't be read (`pointerFile` names it). `stale`: the standard folder only holds the copy from before a move.
 */
export function missingWords(t, { dir, pointerFile, stale }) {
  const text = dir === null
    ? t('move.brokenText', 'Routebound’s note of where its data folder is can’t be read ({file}) – it may have been cut off when the computer lost power.\n\n“Try again” reads it once more. “Use the standard folder” starts Routebound from its standard folder; if your data was in another folder, pick that folder again in Settings › Games › Storage – Routebound offers to use the data there.').replace('{file}', pointerFile)
    : t('move.missingText', '{dir}\n\nIf it’s on an external drive, plug the drive in and choose “Try again”.\n\n“Use the standard folder” starts Routebound from its standard folder instead – your data stays in the other folder, and you can switch back to it any time in Settings › Games › Storage.').replace('{dir}', dir)
      + (stale ? `\n\n${t('move.missingStale', 'Careful: the standard folder only holds the old copy from before the move – runs and saves there are as they were then.')}` : '');
  return {
    title: t('move.missingTitle', 'Routebound can’t find its data folder'),
    text,
    retry: t('move.missingRetry', 'Try again'),
    useDefault: t('move.missingDefault', 'Use the standard folder'),
    quit: t('menu.quit', 'Quit'),
  };
}
