import type { ChildProcess } from "child_process"
import {
  REST,
  type RESTGetAPIGatewayBotResult,
  Routes,
  ShardingManager,
} from "discord.js"
import os from "os"
import path from "path"
import { setTimeout as sleep } from "timers/promises"
import { fileURLToPath } from "url"

import { config } from "@/shared/config"
import { logger } from "@/shared/logger"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const botScript = path.join(__dirname, "shard.js")
const SPARE_SESSION_STARTS = 100 // Discord resets the token of a bot that uses up its daily session starts

const manager = new ShardingManager(botScript, {
  token: config.discord.token,
  totalShards: "auto",
  mode: "process",
  respawn: true,
})

const rest = new REST().setToken(config.discord.token)

const gatewayBot = async () =>
  (await rest.get(Routes.gatewayBot())) as RESTGetAPIGatewayBotResult

const waitForSessionStarts = async () => {
  let gateway = await gatewayBot()
  while (gateway.session_start_limit.remaining <= SPARE_SESSION_STARTS) {
    const { remaining, reset_after } = gateway.session_start_limit
    logger.error(
      `Only ${remaining} Discord logins left today, waiting ${Math.ceil(reset_after / 60_000)} min for them to reset`,
    )
    await sleep(reset_after)
    gateway = await gatewayBot()
  }
  return gateway
}

let stopping = false

const stopShards = (code: number) => {
  stopping = true
  manager.shards.forEach((shard) => shard.kill())
  process.exit(code)
}

const stopIfSessionStartsRunLow = async () => {
  try {
    const { remaining } = (await gatewayBot()).session_start_limit
    if (remaining > SPARE_SESSION_STARTS) return
    logger.error(
      `Only ${remaining} Discord logins left today, stopping instead of restarting shards`,
    )
  } catch (error) {
    logger.error(
      "Couldn't read how many Discord logins are left, stopping instead of restarting shards",
      error,
    )
  }
  stopShards(1)
}

// Attach event listeners before spawning to catch shard 0 events
manager.on("shardCreate", (shard) => {
  logger.info(`Launching shard ${shard.id}...`)

  shard.on("ready", () => {
    logger.info(`Shard ${shard.id} is ready (PID: ${shard.process?.pid})`)
  })

  shard.on("disconnect", () => {
    logger.warn(`Shard ${shard.id} disconnected`)
  })

  shard.on("reconnecting", () => {
    logger.info(`Shard ${shard.id} is reconnecting...`)
  })

  shard.on("death", (process) => {
    if (stopping) return // kill() reports a death for every shard the manager stops on purpose
    const child = process as ChildProcess
    logger.error(
      `Shard ${shard.id} died (exit: ${child.exitCode}, signal: ${child.signalCode})`,
    )
    void stopIfSessionStartsRunLow()
  })

  shard.on("error", (error) => {
    logger.error(`Shard ${shard.id} error`, error)
  })
})

const gateway = await waitForSessionStarts()

manager
  .spawn({
    amount: gateway.shards, // "auto" would call /gateway/bot again, which Discord allows only twice every few seconds
    delay: 5500, // Prevents hitting the identify rate limit
    timeout: 30000,
  })
  .then((shards) => {
    logger.info(
      `All ${shards.size} shard(s) spawned in ${config.environment} mode`,
    )

    const cpuCount = os.cpus().length
    if (shards.size < cpuCount) {
      logger.info(`Running ${shards.size} shard(s) on ${cpuCount} CPU cores`)
    }
  })
  .catch((error) => {
    logger.error("Failed to spawn shards", error)
    process.exit(1)
  })

// Graceful shutdown handler
const shutdown = (signal: string) => {
  logger.info(`Received ${signal}, shutting down shards...`)
  stopShards(0)
}

process.on("SIGINT", () => shutdown("SIGINT"))
process.on("SIGTERM", () => shutdown("SIGTERM"))
