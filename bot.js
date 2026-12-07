// Minecraft bot: joins server -> /login -> /rtp -> waits 15s -> repeats the movements from the video
//
// Setup:   npm install mineflayer vec3
// Run:     node minecraft_bot.js                       (uses CONFIG below)
//          node minecraft_bot.js myserver.com 25565 BotName

const mineflayer = require('mineflayer')
const { Vec3 } = require('vec3')

const CONFIG = {
  host: process.argv[2] || 'localhost',
  port: parseInt(process.argv[3] || '25565', 10),
  username: process.argv[4] || 'MovementBot',
  version: false,          // false = auto-detect; or set e.g. '1.20.4'
  auth: 'offline',         // 'offline' for cracked/offline-mode servers, 'microsoft' for online-mode
  password: 'password123',

  loginDelayMs: 3000,      // wait after spawning before sending /login
  rtpDelayMs: 2000,        // wait after /login before sending /rtp
  afterRtpWaitMs: 15000,   // wait after /rtp before starting movements
  reconnectDelayMs: 30000, // minimum wait before reconnecting if disconnected
}

// Next reconnect delay; gets updated from "You must wait X seconds" kick messages
let nextReconnectMs = CONFIG.reconnectDelayMs

const DIRT_LIKE = ['dirt', 'grass_block', 'sand', 'sandstone', 'coarse_dirt']
const PILLAR_BLOCKS = ['dirt', 'sand', 'sandstone', 'cobblestone', 'oak_planks', 'birch_planks', 'coarse_dirt']

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rand = (min, max) => min + Math.random() * (max - min)
const randInt = (min, max) => Math.floor(rand(min, max + 1))

function startBot() {
  const bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username: CONFIG.username,
    version: CONFIG.version,
    auth: CONFIG.auth,
  })

  let ended = false
  const alive = () => !ended && bot.entity

  // Don't send any movement packets until login + /rtp are done
  // (the server was kicking the bot with "Invalid move player packet")
  bot.physicsEnabled = false

  // FIX for "invalid_player_movement" on Minecraft 26.3-style servers:
  // the server allows only ONE position packet per client tick and resets that counter only
  // when it receives a "tick_end" packet. Mineflayer doesn't send it, so the 2nd position
  // packet gets the bot kicked (see PrismarineJS/mineflayer issue #4189).
  // Workaround: send a tick_end right after every movement packet.
  let debugCount = 0
  let tickEndOk = true
  let mineflayerSendsTickEnd = false
  const MOVE_PACKETS = ['position', 'position_look', 'look', 'flying']
  const origWrite = bot._client.write.bind(bot._client)
  bot._client.write = (name, params) => {
    if (name === 'tick_end') mineflayerSendsTickEnd = true // newer mineflayer handles it itself

    if (/position|look|move/i.test(name) && params && typeof params === 'object') {
      for (const k of ['yaw', 'pitch']) {
        if (typeof params[k] === 'number' && !Number.isFinite(params[k])) {
          console.log(`[debug] fixed non-finite ${k} in ${name}`)
          params[k] = 0
        }
      }
      if (debugCount < 8) {
        debugCount++
        console.log('[debug] outgoing', name, JSON.stringify(params))
      }
    }

    const result = origWrite(name, params)

    if (tickEndOk && !mineflayerSendsTickEnd && MOVE_PACKETS.includes(name)) {
      try {
        origWrite('tick_end', {})
      } catch (err) {
        tickEndOk = false // this protocol version has no tick_end packet
        console.log('[debug] tick_end not available for this version:', err.message)
      }
    }
    return result
  }

  bot.on('login', () => {
    console.log(`[bot] logged in to server, using protocol version ${bot.version}`)
  })

  // ---------- helpers ----------
  async function waitFor(cond, timeoutMs) {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      if (cond()) return true
      await sleep(30)
    }
    return false
  }

  async function lookAround(ms) {
    const end = Date.now() + ms
    while (Date.now() < end && alive()) {
      const yaw = bot.entity.yaw + (Math.random() - 0.5) * 1.8
      const pitch = (Math.random() - 0.5) * 1.0
      await bot.look(yaw, pitch, false).catch(() => {})
      await sleep(rand(120, 450))
    }
  }

  // ---------- movements seen in the video ----------

  // Sprint + jump forward while whipping the camera around
  async function runAndJump(ms) {
    bot.setControlState('forward', true)
    bot.setControlState('sprint', true)
    bot.setControlState('jump', true)
    await lookAround(ms)
    bot.clearControlStates()
  }

  // Dig small holes in dirt/grass/sand near the bot
  async function digNearby() {
    const block = bot.findBlock({
      matching: (b) => b && DIRT_LIKE.includes(b.name),
      maxDistance: 4,
    })
    if (!block || !alive()) return
    try {
      await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), false)
      if (bot.canDigBlock(block)) await bot.dig(block)
    } catch (_) {}
  }

  // Swing the held item a few times
  async function swing(times) {
    for (let i = 0; i < times && alive(); i++) {
      bot.swingArm('right')
      await sleep(rand(150, 400))
    }
  }

  // Place a crafting table on the ground in front (only if the bot has one)
  async function placeCraftingTable() {
    const item = bot.inventory.items().find((i) => i.name === 'crafting_table')
    if (!item || !alive()) return
    try {
      await bot.equip(item, 'hand')
      const yaw = bot.entity.yaw
      const dx = Math.round(-Math.sin(yaw))
      const dz = Math.round(-Math.cos(yaw))
      const ref = bot.blockAt(bot.entity.position.offset(dx, -1, dz))
      if (ref && ref.name !== 'air') {
        await bot.lookAt(ref.position.offset(0.5, 1, 0.5), false)
        await bot.placeBlock(ref, new Vec3(0, 1, 0))
      }
    } catch (_) {}
  }

  // Build a tall tower under yourself by jump-placing blocks
  async function pillarUp(height) {
    const item = bot.inventory.items().find((i) => PILLAR_BLOCKS.includes(i.name))
    if (!item || item.count < height || !alive()) return false
    try {
      await bot.equip(item, 'hand')
      await bot.look(bot.entity.yaw, -Math.PI / 2, true) // look straight down
      for (let i = 0; i < height && alive(); i++) {
        const below = bot.blockAt(bot.entity.position.offset(0, -1, 0))
        if (!below) break
        const targetY = below.position.y + 1.2
        bot.setControlState('jump', true)
        await waitFor(() => bot.entity.position.y > targetY, 1000)
        bot.setControlState('jump', false)
        try {
          await bot.placeBlock(below, new Vec3(0, 1, 0))
        } catch (_) {}
        await sleep(250)
      }
      bot.clearControlStates()
      return true
    } catch (_) {
      bot.clearControlStates()
      return false
    }
  }

  // Break the blocks under the bot to come back down
  async function digDown(count) {
    await bot.look(bot.entity.yaw, -Math.PI / 2, true).catch(() => {})
    for (let i = 0; i < count && alive(); i++) {
      const below = bot.blockAt(bot.entity.position.offset(0, -1, 0))
      if (!below || below.name === 'air' || !bot.canDigBlock(below)) break
      try {
        await bot.dig(below)
      } catch (_) {
        break
      }
      await sleep(300)
    }
  }

  async function behaviorLoop() {
    while (alive()) {
      try {
        await runAndJump(rand(3000, 6000))

        for (let i = 0; i < randInt(2, 4) && alive(); i++) {
          await digNearby()
          await sleep(rand(200, 500))
        }

        await swing(randInt(2, 5))
        await placeCraftingTable()
        await lookAround(rand(1500, 3000))

        const height = randInt(4, 8)
        if (await pillarUp(height)) {
          await lookAround(rand(2500, 5000)) // look around from the top of the tower
          await digDown(height)
        }
      } catch (err) {
        console.log('[bot] behavior error:', err.message)
        await sleep(1000)
      }
    }
  }

  // ---------- main flow ----------
  bot.once('spawn', async () => {
    try {
      const p = bot.entity && bot.entity.position
      console.log('[bot] spawned at', p ? `${p.x} ${p.y} ${p.z}` : 'unknown position',
        '| yaw/pitch:', bot.entity ? `${bot.entity.yaw} ${bot.entity.pitch}` : 'n/a')
      console.log(`[bot] waiting ${CONFIG.loginDelayMs / 1000}s before login...`)
      await sleep(CONFIG.loginDelayMs)
      if (ended) return console.log('[bot] connection closed before /login could be sent')

      bot.chat(`/login ${CONFIG.password}`)
      console.log('[bot] sent /login')

      await sleep(CONFIG.rtpDelayMs)
      if (ended) return console.log('[bot] connection closed before /rtp could be sent')

      bot.chat('/rtp')
      console.log(`[bot] sent /rtp, waiting ${CONFIG.afterRtpWaitMs / 1000}s...`)

      await sleep(CONFIG.afterRtpWaitMs)
      if (ended) return console.log('[bot] connection closed during the 15s wait')

      console.log('[bot] starting movements')
      bot.physicsEnabled = true
      behaviorLoop()
    } catch (err) {
      console.log('[bot] startup flow error:', err.message)
    }
  })

  bot.on('message', (msg) => console.log('[chat]', msg.toString()))
  bot.on('death', () => console.log('[bot] died, respawning...'))
  bot.on('kicked', (reason) => {
    const text = typeof reason === 'string' ? reason : JSON.stringify(reason)
    console.log('[bot] kicked:', text)
    // e.g. "You must wait 48 seconds before logging-in again."
    const m = text.match(/wait\s+(\d+)\s*(?:seconds?|s)/i)
    if (m) {
      nextReconnectMs = (parseInt(m[1], 10) + 10) * 1000 // cooldown + 10s buffer
    } else {
      nextReconnectMs = Math.max(CONFIG.reconnectDelayMs, 60000)
    }
  })

  bot.on('error', (err) => {
    console.log('[bot] error:', err.message)
    // Connection resets are often the server throttling us; back off instead of hammering it
    if (err.code === 'ECONNRESET') nextReconnectMs = Math.max(nextReconnectMs, 60000)
  })

  bot.on('end', () => {
    ended = true
    const delay = Math.max(nextReconnectMs, CONFIG.reconnectDelayMs)
    console.log(`[bot] disconnected, reconnecting in ${Math.round(delay / 1000)}s...`)
    nextReconnectMs = CONFIG.reconnectDelayMs // reset for the next cycle
    setTimeout(startBot, delay)
  })
}

startBot()