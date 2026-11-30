import { inspect } from "node:util"

import chalk, { type ChalkInstance } from "chalk"
import type { ChatInputCommandInteraction, VoiceBasedChannel } from "discord.js"

import { activeRequest } from "./context"

enum LogLevel {
  Info = "info",
  Warn = "warn",
  Error = "error",
}

const LOG_LEVEL_COLORS: Record<LogLevel, ChalkInstance> = {
  [LogLevel.Info]: chalk.green,
  [LogLevel.Warn]: chalk.yellow,
  [LogLevel.Error]: chalk.redBright,
}

const LOG_TIME_ZONE = "America/Toronto"
const LOG_TIME_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: LOG_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
})
const LOG_LEVEL_WIDTH = 5
const LOG_COMMAND_WIDTH = 7

const timestamp = () => {
  const { year, month, day, hour, minute, second } = Object.fromEntries(
    LOG_TIME_FORMAT.formatToParts().map(
      ({ type, value }) => [type, value] as const,
    ),
  )
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`
}

const source = process.env.SHARDS || "manager"

const line = (level: LogLevel, message: string) =>
  [
    chalk.grey(`[${timestamp()}] [${source}]`),
    LOG_LEVEL_COLORS[level](level.padEnd(LOG_LEVEL_WIDTH)),
    message,
  ].join(" ")

const column = (label: string, color: ChalkInstance) =>
  `${color(label.padEnd(LOG_COMMAND_WIDTH))} | `

const inRequest = (message: string) => {
  const current = activeRequest()
  if (!current) return message
  const server = chalk.greenBright(current.guildId ?? "DM")
  return `${column(current.command, chalk.cyanBright)}${server} | ${message}`
}

const duration = (ms: number) =>
  ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`

export const logger = {
  info(message: string) {
    console.log(line(LogLevel.Info, inRequest(message)))
  },

  warn(message: string) {
    console.warn(line(LogLevel.Warn, inRequest(message)))
  },

  error(message: string, error?: unknown) {
    console.error(line(LogLevel.Error, inRequest(message)))
    if (error !== undefined) console.error(inspect(error))
  },

  command(interaction: ChatInputCommandInteraction, durationMs: number) {
    const user = chalk.blueBright(interaction.user.tag)
    const server = chalk.greenBright(
      interaction.guild?.name ?? "Direct Message",
    )
    const value = interaction.options.data[0]?.value
    const query = value === undefined ? "" : `: ${chalk.yellowBright(value)}`
    console.log(
      line(
        LogLevel.Info,
        `${column(interaction.commandName, chalk.cyanBright)}${user} in ${server}${query} (${duration(durationMs)})`,
      ),
    )
  },

  player(channel: VoiceBasedChannel | null, title: string) {
    const server = channel?.guild.name ?? "Direct Message"
    const voice = channel?.name ?? "Unknown channel"
    console.log(
      line(
        LogLevel.Info,
        `${column("PLAYER", chalk.magentaBright)}${chalk.greenBright(`${server} (${voice})`)} - ${chalk.yellowBright(title)}`,
      ),
    )
  },
}
