import { type Client, Events } from "discord.js"
import { AutoPoster } from "topgg-autoposter"

import { config, Environment } from "@/shared/config"
import { logger } from "@/shared/logger"

import type { Command } from "./command"
import { dispatch } from "./dispatch"

export const registerDiscordEvents = (
  client: Client,
  commands: readonly Command[],
) => {
  client.on(Events.Error, (error) => {
    logger.error("❌ Discord client error", error)
  })

  client.on(Events.GuildCreate, (guild) => {
    logger.info(`✅ Joined guild: ${guild.name}`)
  })
  client.on(Events.GuildDelete, (guild) => {
    logger.info(`❌ Left guild: ${guild.name}`)
  })

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isChatInputCommand()) return

    const command = commands.find(
      ({ data }) => data.name === interaction.commandName,
    )

    if (command) void dispatch(command, interaction)
  })

  client.on(Events.ClientReady, () => {
    const shardId = client.shard?.ids[0] ?? 0
    logger.info(`✅ Logged in as ${client.user?.tag} (Shard ${shardId})`)

    // Only post Top.gg stats from shard 0 to avoid duplicate stats
    const isPrimaryShard = shardId === 0
    if (
      config.topggToken &&
      config.environment === Environment.Production &&
      isPrimaryShard
    ) {
      const autoPoster = AutoPoster(config.topggToken, client)
      autoPoster.on("error", (error) => {
        logger.error("❌ Error in top.gg stats posting", error)
      })
      logger.info("⚙️ Top.gg stats posting enabled (shard 0)")
    } else if (!isPrimaryShard) {
      logger.info(`⚙️ Skipping top.gg stats posting (shard ${shardId})`)
    } else {
      logger.info("⚙️ Skipping top.gg stats posting")
    }

    logger.info("🚀 Bamboo On")
  })
}
