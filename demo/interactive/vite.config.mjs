import path from 'node:path';
import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
const root=import.meta.dirname;
export default defineConfig({
  plugins:[react(),tailwind(),{
    name:'offline-demo-only',
    enforce:'pre',
    transform(code,id) {
      if (id !== path.join(root,'app/renderer/src/components/MintBot.tsx')) return;
      // Desktop autofocus is useful in its own window. In a scaled iframe
      // it scrolls the host document to the composer on scene entry.
      const patched=code.replace(/(<ChatTextarea\b[^>]*?)\sautoFocus(?=\s|\/?>)/u,'$1');
      if (patched!==code) return {code:patched,map:null};
    },
    resolveId(id,importer) {
      if(id==='./replica' && importer?.endsWith('/components/paper/desktop.ts'))return path.join(root,'guide/paper-replica.js');
      if (/\/voice-capture$/.test(id)) return path.join(root,'voice-source.ts');
      if (/\/diff-highlight$/.test(id)) return '\0demo-diff-highlight';
      if (/\/PdfReader$/.test(id)) return '\0demo-pdf';
      if (id==='docx-preview') return '\0demo-docx';
    },
    load(id) {
      if (id==='\0demo-diff-highlight') return 'export const inferLang=()=>undefined, warmupLanguage=async()=>{},tokenizeLine=async()=>null,tokenizeLines=async()=>null;';
      if (id==='\0demo-pdf') return 'export default function PdfReader(){return "演示不打开 PDF 文件。"}';
      if (id==='\0demo-docx') return 'export async function renderAsync(){throw Error("演示不打开 Word 文件。")}';
    },
  }],define:{__DEMO_RELEASE__:JSON.stringify(process.env.EM_DEMO_VERSION)},root,base:'./',publicDir:false,cacheDir:path.join(root,'vite-cache'),
  resolve:{alias:{'@shared':path.join(root,'app/shared'),'@':path.join(root,'app/renderer/src')}},
  build:{outDir:'site-dist',cssCodeSplit:false,rollupOptions:{input:['index.html','guide.html'].map(n=>path.join(root,n)),output:{assetFileNames:asset=>(asset.names??[asset.name]).some(n=>n?.endsWith('.css'))?'assets/renderer.css':'assets/[name]-[hash][extname]'}}},
  logLevel:'warn',
});
