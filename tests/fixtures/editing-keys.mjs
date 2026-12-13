// Chromium uses the host's editing keys for rich-text and plain text fields.
const mac=process.platform==='darwin'

export const editingKeys={
  documentStart:mac?'Meta+ArrowUp':'Control+Home',
  documentEnd:mac?'Meta+ArrowDown':'Control+End',
  lineStart:mac?'Meta+ArrowLeft':'Home',
  lineEnd:mac?'Meta+ArrowRight':'End',
  selectToLineStart:mac?'Meta+Shift+ArrowLeft':'Shift+Home',
  selectToLineEnd:mac?'Meta+Shift+ArrowRight':'Shift+End',
  redo:mac?'Meta+Shift+z':'Control+y'
}
