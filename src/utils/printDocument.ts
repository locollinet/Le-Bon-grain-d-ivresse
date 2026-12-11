/**
 * Déclenche l'impression / export PDF du navigateur en définissant temporairement
 * `document.title` pour proposer un nom de fichier PDF propre (ex. FA-2026-0001.pdf).
 */
export function printDocumentWithTitle(filenameTitle: string): void {
  const previousTitle = document.title;
  const cleanTitle = filenameTitle.trim();
  if (cleanTitle) {
    document.title = cleanTitle;
  }

  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    document.title = previousTitle;
    window.removeEventListener('afterprint', restore);
  };

  window.addEventListener('afterprint', restore);
  window.print();
  // Garde-fou si le navigateur ne déclenche pas afterprint
  setTimeout(restore, 1500);
}
