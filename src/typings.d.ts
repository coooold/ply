declare module 'diff' {
  export function diffLines(a:string,b:string,options?:{maxEditLength?:number}):
    {value:string,added?:boolean,removed?:boolean,count:number}[]|undefined
}
