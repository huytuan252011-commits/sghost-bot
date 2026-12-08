const mineflayer = require('mineflayer')
const { Vec3 } = require('vec3')

const CONFIG = {
  host: process.env.MC_HOST || process.argv[2] || 'Wience.aternos.me',
  port: parseInt(process.env.MC_PORT || process.argv[3] || '62783', 10),
  username: process.env.BOT_USERNAME || process.argv[4] || 'AtlasChaosBot',
  count: parseInt(process.env.BOT_COUNT || process.argv[5] || '2', 10),
  version: false,
  auth: 'offline',
  password: process.env.BOT_PASSWORD || 'password123',

  loginDelayMs: 3000,
  rtpDelayMs: 2000,
  afterRtpWaitMs: 15000,
  reconnectDelayMs: 30000,
  staggerJoinMs: 4000,
}

const DIRT_LIKE = ['dirt', 'grass_block', 'sand', 'sandstone', 'coarse_dirt']
const PILLAR_BLOCKS = ['dirt', 'sand', 'sandstone', 'cobblestone', 'oak_planks', 'birch_planks', 'coarse_dirt']

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rand = (min, max) => min + Math.random() * (max - min)
const randInt = (min, max) => Math.floor(rand(min, max + 1))

function startBot(botUsername) {
  let nextReconnectMs = CONFIG.reconnectDelayMs

  function connect() {
    const bot = mineflayer.createBot({
      host: CONFIG.host,
      port: CONFIG.port,
      username: botUsername,
      version: CONFIG.version,
      auth: CONFIG.auth,
    })

    let ended = false
    const alive = () => !ended && bot.entity

    bot.physicsEnabled = false

    let debugCount = 0
    let tickEndOk = true
    let mineflayerSendsTickEnd = false
    const MOVE_PACKETS = ['position', 'position_look', 'look', 'flying']
    const origWrite = bot._client.write.bind(bot._client)
    bot._client.write = (name, params) => {
      if (name === 'tick_end') mineflayerSendsTickEnd = true

      if (/position|look|move/i.test(name) && params && typeof params === 'object') {
        for (const k of ['yaw', 'pitch']) {
          if (typeof params[k] === 'number' && !Number.isFinite(params[k])) {
            console.log(`[${botUsername}][debug] fixed non-finite ${k} in ${name}`)
            params[k] = 0
          }
        }
        if (debugCount < 8) {
          debugCount++
          console.log(`[${botUsername}][debug] outgoing`, name, JSON.stringify(params))
        }
      }

      const result = origWrite(name, params)

      if (tickEndOk && !mineflayerSendsTickEnd && MOVE_PACKETS.includes(name)) {
        try {
          origWrite('tick_end', {})
        } catch (err) {
          tickEndOk = false
          console.log(`[${botUsername}][debug] tick_end not available for this version:`, err.message)
        }
      }
      return result
    }

    bot.on('login', () => {
      console.log(`[${botUsername}] logged in to server, using protocol version ${bot.version}`)
    })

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

    async function runAndJump(ms) {
      bot.setControlState('forward', true)
      bot.setControlState('sprint', true)
      bot.setControlState('jump', true)
      await lookAround(ms)
      bot.clearControlStates()
    }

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

    async function swing(times) {
      for (let i = 0; i < times && alive(); i++) {
        bot.swingArm('right')
        await sleep(rand(150, 400))
      }
    }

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

    async function pillarUp(height) {
      const item = bot.inventory.items().find((i) => PILLAR_BLOCKS.includes(i.name))
      if (!item || item.count < height || !alive()) return false
      try {
        await bot.equip(item, 'hand')
        await bot.look(bot.entity.yaw, -Math.PI / 2, true)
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
            await lookAround(rand(2500, 5000))
            await digDown(height)
          }
        } catch (err) {
          console.log(`[${botUsername}] behavior error:`, err.message)
          await sleep(1000)
        }
      }
    }

    bot.once('spawn', async () => {
      try {
        const p = bot.entity && bot.entity.position
        console.log(
          `[${botUsername}] spawned at`,
          p ? `${p.x} ${p.y} ${p.z}` : 'unknown position',
          '| yaw/pitch:',
          bot.entity ? `${bot.entity.yaw} ${bot.entity.pitch}` : 'n/a'
        )
        console.log(`[${botUsername}] waiting ${CONFIG.loginDelayMs / 1000}s before login...`)
        await sleep(CONFIG.loginDelayMs)
        if (ended) return console.log(`[${botUsername}] connection closed before /login could be sent`)

        bot.chat(`/login ${CONFIG.password}`)
        console.log(`[${botUsername}] sent /login`)

        await sleep(CONFIG.rtpDelayMs)
        if (ended) return console.log(`[${botUsername}] connection closed before /rtp could be sent`)

        bot.chat('/rtp')
        console.log(`[${botUsername}] sent /rtp, waiting ${CONFIG.afterRtpWaitMs / 1000}s...`)

        await sleep(CONFIG.afterRtpWaitMs)
        if (ended) return console.log(`[${botUsername}] connection closed during the 15s wait`)

        console.log(`[${botUsername}] starting movements`)
        bot.physicsEnabled = true
        behaviorLoop()
      } catch (err) {
        console.log(`[${botUsername}] startup flow error:`, err.message)
      }
    })

    bot.on('message', (msg) => console.log(`[${botUsername}][chat]`, msg.toString()))
    bot.on('death', () => console.log(`[${botUsername}] died, respawning...`))
    bot.on('kicked', (reason) => {
      const text = typeof reason === 'string' ? reason : JSON.stringify(reason)
      console.log(`[${botUsername}] kicked:`, text)
      const m = text.match(/wait\s+(\d+)\s*(?:seconds?|s)/i)
      if (m) {
        nextReconnectMs = (parseInt(m[1], 10) + 10) * 1000
      } else {
        nextReconnectMs = Math.max(CONFIG.reconnectDelayMs, 60000)
      }
    })

    bot.on('error', (err) => {
      console.log(`[${botUsername}] error:`, err.message)
      if (err.code === 'ECONNRESET') nextReconnectMs = Math.max(nextReconnectMs, 60000)
    })

    bot.on('end', () => {
      ended = true
      const delay = Math.max(nextReconnectMs, CONFIG.reconnectDelayMs)
      console.log(`[${botUsername}] disconnected, reconnecting in ${Math.round(delay / 1000)}s...`)
      nextReconnectMs = CONFIG.reconnectDelayMs
      setTimeout(connect, delay)
    })
  }

  connect()
}

async function main() {
  const total = Math.max(1, CONFIG.count)
  for (let i = 1; i <= total; i++) {
    const name = total === 1 ? CONFIG.username : `${CONFIG.username}_${i}`
    console.log(`[launcher] starting bot ${i}/${total} as "${name}" -> ${CONFIG.host}:${CONFIG.port}`)
    startBot(name)
    if (i < total) await sleep(CONFIG.staggerJoinMs)
  }
}

main()
