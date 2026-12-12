import {ContentIndex,type IndexRequest} from './domain/searchContent'

const index=new ContentIndex()
self.onmessage=({data}:MessageEvent<IndexRequest>)=>self.postMessage(index.handle(data))
