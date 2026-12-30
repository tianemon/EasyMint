// Pinned standalone CLI. Never fetch a remote executable from an end-user session.
const fs=require("node:fs"), path=require("node:path"), crypto=require("node:crypto");
const {execFileSync}=require("node:child_process");
const version="2.7.2";
const hashes={
  arm64:"03f862277038030a58b875c2d091a3933727669bc1ad1ec77dda90bd15ccf9ab",
  x64:"e9b7faff2c159d5a50d4a14c276f9115931d368df1950e717bca9895276f4797",
};
function prepareEasyTier(arch, output) {
  if(!hashes[arch])throw Error("Unsupported EasyTier architecture: "+arch);
  const cache=path.join(__dirname,"../temp/runtime-resources");
  fs.mkdirSync(cache,{recursive:true});
  const folder="easytier-macos-"+(arch==="arm64"?"aarch64":"x86_64");
  const name=folder+"-v"+version+".zip",zip=path.join(cache,name);
  const verified=file=>fs.existsSync(file)&&crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")===hashes[arch];
  if(!verified(zip)){
    const tmp=zip+"."+crypto.randomUUID();
    try{
      execFileSync("/usr/bin/curl",["-fsSL","--max-time","180","--retry","2","--proto","=https","--proto-redir","=https",
        "https://github.com/EasyTier/EasyTier/releases/download/v"+version+"/"+name,"-o",tmp]);
      if(!verified(tmp))throw Error("EasyTier archive checksum mismatch");
      fs.renameSync(tmp,zip);
    }finally{fs.rmSync(tmp,{force:true});}
  }
  const directory=path.join(output||cache,"easytier");
  fs.mkdirSync(directory,{recursive:true});
  const core=path.join(directory,"easytier-core");
  const data=execFileSync("/usr/bin/unzip",["-p",zip,folder+"/easytier-core"],{maxBuffer:64*1024*1024});
  fs.writeFileSync(core,data,{mode:0o755});
  fs.chmodSync(core,0o755);
  fs.copyFileSync(path.join(__dirname,"../resources/easytier-license.txt"),path.join(directory,"LICENSE.txt"));
}
module.exports={prepareEasyTier};
if(require.main===module)prepareEasyTier(process.arch);
