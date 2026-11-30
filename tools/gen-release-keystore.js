#!/usr/bin/env node
/**
 * 生成正式发布签名密钥（只在本机运行一次，生成的 jks / b64 都被 .gitignore 排除）。
 *
 * 用法：
 *   KEYSTORE_PASSWORD='你的强密码' node tools/gen-release-keystore.js
 *
 * 生成后把 android/app/release.jks.b64 的内容填到 GitHub Secrets：
 *   UPLOAD_KEYSTORE_BASE64
 *   UPLOAD_STORE_PASSWORD
 *   UPLOAD_KEY_PASSWORD
 *   UPLOAD_KEY_ALIAS
 *
 * ⚠️ 密钥一旦丢失，已发布 App 将无法再更新（只能换新包名从头来）；
 *    密钥泄露则任何人都能冒充签名。请离线备份，切勿提交仓库或发到聊天工具。
 */
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const KEYSTORE = path.join(ROOT, 'android', 'app', 'release.jks')
const B64_FILE = `${KEYSTORE}.b64`
const ALIAS = 'yueyuemusic'
const PASSWORD = process.env.KEYSTORE_PASSWORD ?? ''

if (PASSWORD.length < 8) {
  console.error('✗ KEYSTORE_PASSWORD 至少 8 位。示例：')
  console.error("  KEYSTORE_PASSWORD='your-strong-password' node tools/gen-release-keystore.js")
  process.exit(1)
}
if (fs.existsSync(KEYSTORE)) {
  console.error(`✗ 已存在 ${KEYSTORE}，拒绝覆盖。确认要重做请先手动删除并备份旧密钥。`)
  process.exit(1)
}

const javaHome = process.env.JAVA_HOME
const keytool = javaHome
  ? path.join(javaHome, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool')
  : (process.platform === 'win32' ? 'keytool.exe' : 'keytool')
const probe = spawnSync(keytool, ['-help'], { stdio: 'ignore', shell: process.platform === 'win32' })
if (probe.error || probe.status !== 0) {
  console.error('✗ 找不到可用的 keytool，请先安装 JDK 17 并设置 JAVA_HOME。')
  console.error('  本机快速装法（PowerShell）：')
  console.error("  iwr 'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse' -OutFile \"$env:TEMP\\jdk17.zip\"")
  console.error('  Expand-Archive "$env:TEMP\\jdk17.zip" "$env:TEMP\\jdk17" -Force')
  console.error('  $env:JAVA_HOME = (Get-ChildItem "$env:TEMP\\jdk17" -Directory | Select-Object -First 1).FullName')
  console.error('  然后重新执行本命令。')
  process.exit(1)
}
const args = [
  '-genkeypair', '-v',
  '-keystore', KEYSTORE,
  '-alias', ALIAS,
  '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
  '-storepass', PASSWORD, '-keypass', PASSWORD,
  '-dname', 'CN=Yueyue Sleep, OU=Mobile, O=Yueyue, L=Beijing, ST=Beijing, C=CN',
]

console.log('→ 正在生成 RSA 2048 密钥，有效期 10000 天…')
const result = spawnSync(keytool, args, { stdio: 'inherit', shell: process.platform === 'win32' })
if (result.status !== 0) {
  if (fs.existsSync(KEYSTORE)) fs.unlinkSync(KEYSTORE)
  console.error('✗ keytool 执行失败，已清理半成品。请检查 JAVA_HOME / JDK 是否可用。')
  process.exit(1)
}

const b64 = fs.readFileSync(KEYSTORE).toString('base64')
fs.writeFileSync(B64_FILE, `${b64}\n`, { mode: 0o600 })

console.log('\n✓ 生成完成：')
console.log(`  ${KEYSTORE}`)
console.log(`  ${B64_FILE}`)
console.log('\n→ GitHub Secrets 需要设置 4 项：')
console.log('  UPLOAD_KEYSTORE_BASE64  = <release.jks.b64 文件全文>')
console.log(`  UPLOAD_STORE_PASSWORD   = ${PASSWORD.length} 位密码（填生成时用的那个）`)
console.log('  UPLOAD_KEY_PASSWORD     = 同上（脚本里 storepass 与 keypass 相同）')
console.log(`  UPLOAD_KEY_ALIAS        = ${ALIAS}`)
console.log('\n→ 校验证书指纹（发布前务必记下 SHA-256）：')
console.log(`  keytool -list -v -keystore "${KEYSTORE}" -alias ${ALIAS}`)
console.log('\n⚠️ 换签名后无法覆盖安装旧 debug 包，测试机需卸载重装。')
