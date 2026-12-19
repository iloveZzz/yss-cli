import { materialIcons, type Material } from './content'
const pictures = import.meta.glob('./art/*.svg',{ eager:true,import:'default' }) as Record<string,string>
export function picture(name:string) { return pictures['./art/'+name+'.svg'] }
export function illustration(group:Material) { return picture(materialIcons[group]) }
