// A lightweight fallback shared by workspace search and offline navigation.
const declaration=/^\s*(?:(?:export|default|declare|async|abstract|public|protected|private|static|final|pub)\s+)*(?:func(?:\s+\([^)]*\))?|class|function\*?|type|def|fn|const|let|var|interface|enum|message|struct|trait|namespace)\s+([$_\p{ID_Start}][$_\p{ID_Continue}]*)/u
export function lineSymbol(line:string){
  const match=declaration.exec(line)
  if(match)return {name:match[1],character:match[0].length-match[1].length}
}
