export const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')

// Harness uses backticks in prose; HTML reports keep the identifier, not the markup.
export const inline = text => escape(text).replace(/\x60([^\x60\n]+)\x60/g,'<code>$1</code>')
