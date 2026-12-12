#!/usr/bin/env node
/**
 * CorePulse GitHub 发布脚本
 *
 * 做四件事：确保仓库存在 → 提交并推送代码与 tag → 创建（或复用）Release → 上传打包产物。
 *
 * 用法（GitHub 已禁用密码认证，必须使用 Personal Access Token）：
 *   GITHUB_TOKEN=ghp_xxx node scripts/publish-github.mjs
 *
 * 可选环境变量：
 *   GITHUB_OWNER      仓库所有者，默认 msyvex
 *   GITHUB_REPO       仓库名，默认 corepulse
 *   GITHUB_PRIVATE    true 时创建私有仓库（默认公开）
 *   GIT_EMAIL         提交邮箱，默认 18501995834@163.com
 *   RELEASE_DIR       产物目录，默认自动扫描 release-* 目录下以 CorePulse-版本号 开头的文件
 *
 * Token 权限：classic PAT 勾选 repo；fine-grained PAT 需 Contents + Administration 读写。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = pkg.version
const tag = `v${version}`
const owner = process.env.GITHUB_OWNER || 'msyvex'
const repo = process.env.GITHUB_REPO || 'corepulse'
const email = process.env.GIT_EMAIL || '18501995834@163.com'
const token = process.env.GITHUB_TOKEN || ''
const description =
  '面向游戏场景的 Windows 硬件监控与调校工具：实时温度/占用/帧率面板、可自定义数据面板、轻量游戏内覆盖层、风扇曲线与驱动层超频，支持托盘常驻与开机自启。'

if (!token) {
  console.error('缺少 GITHUB_TOKEN。GitHub 不支持密码认证，请先生成 Personal Access Token：')
  console.error('  GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token (repo 权限)')
  console.error('然后执行：GITHUB_TOKEN=ghp_xxx node scripts/publish-github.mjs')
  process.exit(1)
}

const API = 'https://api.github.com'
const baseHeaders = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'corepulse-release'
}

async function api(pathname, init = {}) {
  const res = await fetch(API + pathname, { ...init, headers: { ...baseHeaders, ...(init.headers || {}) } })
  const text = await res.text()
  let data
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { ok: res.ok, status: res.status, data }
}

/** git 统一带上关闭证书吊销检查的配置，规避 Windows schannel 的 CRYPT_E_NO_REVOCATION_CHECK */
function git(args, opts = {}) {
  return execFileSync('git', ['-c', 'http.schannelCheckRevoke=false', ...args], {
    cwd: root,
    stdio: 'inherit',
    ...opts
  })
}

function gitOut(args) {
  return execFileSync('git', ['-c', 'http.schannelCheckRevoke=false', ...args], {
    cwd: root,
    encoding: 'utf8'
  }).trim()
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function collectAssets() {
  const forced = process.env.RELEASE_DIR
  const dirs = forced
    ? [path.join(root, forced)]
    : fs
        .readdirSync(root)
        .filter((d) => /^release/.test(d) && fs.statSync(path.join(root, d)).isDirectory())
        .map((d) => path.join(root, d))

  const files = []
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(`CorePulse-${version}`)) continue
      if (!/\.(exe|blockmap|zip|msi)$/i.test(name)) continue
      files.push(path.join(dir, name))
    }
  }
  return files.sort((a, b) => a.localeCompare(b))
}

function buildReleaseBody(assets) {
  const notesFile = path.join(root, 'docs', 'release-notes', `${tag}.md`)
  let body = fs.existsSync(notesFile)
    ? fs.readFileSync(notesFile, 'utf8')
    : `# CorePulse ${tag}\n\n版本 ${version}。`

  if (assets.length) {
    const lines = assets.map((f) => `${sha256(f)}  ${path.basename(f)}`)
    body += `\n\n## SHA-256 校验\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n`
  }
  return body
}

async function main() {
  const me = await api('/user')
  if (!me.ok) {
    console.error('令牌校验失败：', JSON.stringify(me.data))
    process.exit(1)
  }
  console.log(`✓ 令牌有效，账号：${me.data.login}`)

  // 1. 仓库
  let repoInfo = await api(`/repos/${owner}/${repo}`)
  if (repoInfo.ok) {
    console.log(`✓ 仓库已存在：${repoInfo.data.html_url}`)
  } else if (repoInfo.status === 404) {
    const created = await api('/user/repos', {
      method: 'POST',
      body: JSON.stringify({
        name: repo,
        description,
        private: process.env.GITHUB_PRIVATE === 'true',
        has_issues: true,
        has_wiki: false
      })
    })
    if (!created.ok) {
      console.error('创建仓库失败：', JSON.stringify(created.data))
      process.exit(1)
    }
    repoInfo = created
    console.log(`✓ 已创建仓库：${created.data.html_url}`)
  } else {
    console.error('查询仓库失败：', JSON.stringify(repoInfo.data))
    process.exit(1)
  }

  // 2. 本地提交
  if (!fs.existsSync(path.join(root, '.git'))) {
    git(['init', '-b', 'main'])
    console.log('✓ 已初始化本地 git 仓库')
  }
  git(['config', 'user.name', owner])
  git(['config', 'user.email', email])

  if (gitOut(['status', '--porcelain'])) {
    git(['add', '-A'])
    git(['commit', '-m', `chore(release): ${tag}`])
    console.log(`✓ 已提交变更（${tag}）`)
  } else {
    console.log('· 工作区干净，无需提交')
  }
  git(['branch', '-M', 'main'])

  // 3. tag（用 tag -l 判断，避免 rev-parse 在 tag 不存在时输出歧义提示）
  const hasTag = gitOut(['tag', '-l', tag]) !== ''
  if (!hasTag) {
    git(['tag', '-a', tag, '-m', `CorePulse ${tag}`])
    console.log(`✓ 已创建 tag ${tag}`)
  } else {
    console.log(`· tag ${tag} 已存在`)
  }

  // 4. 推送（token 只在本次命令中作为 URL 凭据出现，不写入 .git/config）
  const remoteUrl = `https://x-access-token:${token}@github.com/${owner}/${repo}.git`
  try {
    git(['push', remoteUrl, 'main:main'])
    git(['push', remoteUrl, tag])
    console.log('✓ 代码与 tag 已推送')
  } catch (error) {
    console.error('推送失败。若远端仓库已有提交，请先手动合并后再发布。')
    throw error
  }

  // 5. 产物
  const assets = collectAssets()
  if (!assets.length) {
    console.error(`未找到版本 ${version} 的打包产物，请先运行 npm run dist`)
    process.exit(1)
  }
  console.log(`✓ 待上传产物 ${assets.length} 个：${assets.map((f) => path.basename(f)).join(', ')}`)

  // 6. Release
  const body = buildReleaseBody(assets)
  let release
  const existing = await api(`/repos/${owner}/${repo}/releases/tags/${tag}`)
  if (existing.ok) {
    release = existing.data
    console.log(`· Release ${tag} 已存在，复用：${release.html_url}`)
  } else {
    const created = await api(`/repos/${owner}/${repo}/releases`, {
      method: 'POST',
      body: JSON.stringify({
        tag_name: tag,
        name: `CorePulse ${tag}`,
        body,
        draft: false,
        prerelease: false
      })
    })
    if (!created.ok) {
      console.error('创建 Release 失败：', JSON.stringify(created.data))
      process.exit(1)
    }
    release = created.data
    console.log(`✓ 已创建 Release：${release.html_url}`)
  }

  // 7. 上传 assets（同名跳过，避免重复上传 85MB 文件）
  for (const file of assets) {
    const name = path.basename(file)
    if (release.assets?.some((a) => a.name === name)) {
      console.log(`· 已存在，跳过：${name}`)
      continue
    }
    const size = fs.statSync(file).size
    console.log(`↑ 上传 ${name}（${(size / 1024 / 1024).toFixed(1)} MB）…`)
    const res = await fetch(
      `https://uploads.github.com/repos/${owner}/${repo}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`,
      {
        method: 'POST',
        headers: { ...baseHeaders, 'Content-Type': 'application/octet-stream' },
        body: fs.readFileSync(file)
      }
    )
    if (!res.ok) {
      console.error(`✗ 上传 ${name} 失败：HTTP ${res.status} ${await res.text()}`)
      process.exit(1)
    }
    console.log(`✓ 上传完成：${name}`)
  }

  console.log(`\n发布完成：${release.html_url}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
