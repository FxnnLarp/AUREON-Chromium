const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes,createCipheriv,createDecipheriv}=require('node:crypto');
const {spawnSync}=require('node:child_process');

const files={
  preferences:{encrypted:'preferences.enc',legacy:'preferences.json'},
  session:{encrypted:'session-tabs.enc',legacy:'session-tabs.json'},
  wallpaper:{encrypted:'wallpaper.enc',legacy:'wallpaper.jpg'},
  wallpaperGallery:{encrypted:'wallpaper-gallery.enc',legacy:null},
  intelligenceKey:{encrypted:'intelligence-key.enc',legacy:'intelligence-key.json'},
  youtubeClient:{encrypted:'youtube-client.enc',legacy:null},
  youtubeToken:{encrypted:'youtube-token.enc',legacy:null}
};
const magic=Buffer.from('AUREON01');
const keyMagic=Buffer.from('AUREON-DPAPI1');
const nonceLength=12,tagLength=16;
const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');

function dpapi(bytes,decrypt=false){
  // Protect the master key for the current Windows user. No key is placed in
  // command-line arguments, logs, environment variables, or temporary files.
  const method=decrypt?'Unprotect':'Protect';
  const command="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); $entropy=[Text.Encoding]::UTF8.GetBytes('AUREON profile key v1'); $result=[System.Security.Cryptography.ProtectedData]::"+method+"($bytes,$entropy,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($result))";
  const result=spawnSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',command],{input:bytes.toString('base64'),encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:64000});
  if(result.error||result.status!==0||!result.stdout.trim())throw new Error('Der Windows-Profil-Schlüssel konnte nicht '+(decrypt?'entschlüsselt':'geschützt')+' werden.');
  return Buffer.from(result.stdout.trim(),'base64');
}

function createSecureStorage(directory,{readOnly=false}={}){
  const keyFile=path.join(directory,'profile-key.bin');
  let keyPromise=null;

  function definition(kind){
    if(Object.hasOwn(files,kind))return files[kind];
    const image=/^wallpaperItem:([a-f0-9]{64})$/.exec(kind);
    if(image)return {encrypted:'wallpaper-item-'+image[1]+'.enc',legacy:null};
    throw new Error('Unbekannter verschlüsselter Profiltyp.');
  }
  function file(kind){return path.join(directory,definition(kind).encrypted)}
  function legacyFile(kind){const name=definition(kind).legacy;return name?path.join(directory,name):null}
  async function exists(filename){try{await fs.access(filename);return true}catch(error){if(error.code==='ENOENT')return false;throw error}}
  async function atomicWrite(filename,contents){
    const temporary=filename+'.tmp';
    await fs.writeFile(temporary,contents);await fs.rename(temporary,filename);
  }
  async function ensureAvailable(){
    if(process.platform!=='win32')throw new Error('Die Windows-Verschlüsselung ist auf diesem System nicht verfügbar.');
    await fs.access(powershell);
  }
  async function getKey(create){
    if(!keyPromise)keyPromise=(async()=>{
      await ensureAvailable();
      if(await exists(keyFile)){
        const protectedKey=await fs.readFile(keyFile);
        if(!protectedKey.subarray(0,keyMagic.length).equals(keyMagic))throw new Error('Ungültiges Profil-Schlüssel-Format.');
        const key=dpapi(protectedKey.subarray(keyMagic.length),true);
        if(key.length!==32)throw new Error('Der Profil-Schlüssel ist ungültig.');
        return key;
      }
      if(!create||readOnly)throw new Error('Der verschlüsselte Profil-Schlüssel fehlt.');
      for(const kind of Object.keys(files))if(await exists(file(kind)))throw new Error('Verschlüsselte Profildaten sind vorhanden, aber ihr Schlüssel fehlt.');
      const key=randomBytes(32);
      const protectedKey=dpapi(key);
      if(!dpapi(protectedKey,true).equals(key))throw new Error('Die Windows-Schlüsselprüfung ist fehlgeschlagen.');
      await atomicWrite(keyFile,Buffer.concat([keyMagic,protectedKey]));
      return key;
    })().catch(error=>{keyPromise=null;throw error});
    return keyPromise;
  }
  function context(kind){return Buffer.from('AUREON:'+kind+':1')}
  async function decrypt(kind,contents){
    if(contents.length<magic.length+nonceLength+tagLength||!contents.subarray(0,magic.length).equals(magic))throw new Error('Ungültiges verschlüsseltes Profilformat: '+kind);
    const nonce=contents.subarray(magic.length,magic.length+nonceLength);
    const tag=contents.subarray(magic.length+nonceLength,magic.length+nonceLength+tagLength);
    const decipher=createDecipheriv('aes-256-gcm',await getKey(false),nonce);
    decipher.setAAD(context(kind));decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(contents.subarray(magic.length+nonceLength+tagLength)),decipher.final()]);
  }
  async function write(kind,contents){
    if(readOnly)throw new Error('Das Inkognito-Profil kann keine regulären Profildaten speichern.');
    const nonce=randomBytes(nonceLength);
    const cipher=createCipheriv('aes-256-gcm',await getKey(true),nonce);cipher.setAAD(context(kind));
    const encrypted=Buffer.concat([cipher.update(contents),cipher.final()]);
    await atomicWrite(file(kind),Buffer.concat([magic,nonce,cipher.getAuthTag(),encrypted]));
  }
  async function removeLegacy(kind){
    const legacy=legacyFile(kind);if(readOnly||!legacy)return;
    for(const filename of [legacy,legacy+'.tmp'])await fs.rm(filename,{force:true});
  }
  async function read(kind,validate=()=>{}){
    if(await exists(file(kind))){
      const contents=await decrypt(kind,await fs.readFile(file(kind)));
      validate(contents);
      await removeLegacy(kind);
      return contents;
    }
    const legacy=legacyFile(kind);if(!legacy)return null;
    const oldFile=await exists(legacy)?legacy:legacy+'.tmp';
    if(!await exists(oldFile))return null;
    const contents=await fs.readFile(oldFile);validate(contents);
    if(!readOnly){
      await write(kind,contents);
      const verified=await decrypt(kind,await fs.readFile(file(kind)));
      if(!verified.equals(contents))throw new Error('Die verschlüsselte Migration konnte nicht bestätigt werden.');
      await removeLegacy(kind);
    }
    return contents;
  }
  async function readJson(kind){
    const contents=await read(kind,data=>{
      const value=JSON.parse(data.toString('utf8'));
      if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Ungültige Profildaten: '+kind);
    });
    return contents===null?null:JSON.parse(contents.toString('utf8'));
  }
  async function remove(kind){
    if(readOnly)return;
    await removeLegacy(kind);
    await fs.rm(file(kind),{force:true});await fs.rm(file(kind)+'.tmp',{force:true});
  }
  async function migrateWallpaper(){
    if(await exists(legacyFile('wallpaper'))||await exists(legacyFile('wallpaper')+'.tmp'))await read('wallpaper');
  }
  return {file,legacyFile,read,readJson,write,remove,migrateWallpaper,ensureAvailable};
}

module.exports={createSecureStorage};
