import { spawn } from "node:child_process"
import { finished, PassThrough, pipeline } from "node:stream"

import {
  BaseExtractor,
  type ExtractorInfo,
  type ExtractorSearchContext,
  type ExtractorStreamable,
  FFmpeg,
  FFMPEG_ARGS_STRING,
  type GuildQueueHistory,
  Playlist,
  QueryType,
  StreamType,
  Track,
} from "discord-player"
import { match, P } from "ts-pattern"

import { PLAYBACK_VOLUME } from "@/shared/constants"
import { recordFailure } from "@/shared/context"
import { BambooError } from "@/shared/errors"
import { isLink, millisecondsToTimeString } from "@/shared/format"
import { logger } from "@/shared/logger"

import {
  getAlbumWithSongs,
  getPlaylistWithSongs,
  getSimilarSongs,
  getSongUrl,
  idFromLink,
  searchSongs,
} from "./api"
import {
  ALBUM_LINK,
  EXTRACTOR_IDENTIFIER,
  NETEASE_LINKS,
  PLAYLIST_LINK,
  SONG_LINK,
} from "./constants"
import type { NeteaseSong } from "./types"

class ClosesWithReader extends PassThrough {
  override pipe<T extends NodeJS.WritableStream>(
    destination: T,
    options?: { end?: boolean },
  ): T {
    finished(destination, () => this.destroy()) // discord-player drops the reader on a skip without closing this stream, which would leave ffmpeg running
    return super.pipe(destination, options)
  }
}

export class NeteaseExtractor extends BaseExtractor {
  static override identifier = EXTRACTOR_IDENTIFIER

  public override createBridgeQuery = (track: Track) => track.url

  override activate(): Promise<void> {
    this.protocols = ["bamboo"]
    return Promise.resolve()
  }

  override deactivate(): Promise<void> {
    this.protocols = []
    return Promise.resolve()
  }

  override validate(query: string): Promise<boolean> {
    return Promise.resolve(
      NETEASE_LINKS.some((link) => query.startsWith(link)) || !isLink(query),
    )
  }

  override async handle(
    query: string,
    context: ExtractorSearchContext,
  ): Promise<ExtractorInfo> {
    try {
      return await match(query)
        .with(P.string.startsWith(ALBUM_LINK), (link) =>
          this.album(link, context),
        )
        .with(P.string.startsWith(PLAYLIST_LINK), (link) =>
          this.playlist(link, context),
        )
        .otherwise((text) => this.firstHit(text, context))
    } catch (error) {
      if (error instanceof BambooError) recordFailure(error)
      else logger.error(`Lookup failed for ${query}`, error)
      return this.createResponse()
    }
  }

  override async stream(track: Track): Promise<ExtractorStreamable> {
    const url = await getSongUrl(idFromLink(track.url))
    const ffmpeg = spawn(
      FFmpeg.resolve().command,
      [
        ...FFMPEG_ARGS_STRING(url, "opus"),
        "-af",
        `volume=${PLAYBACK_VOLUME}`,
        "-frame_duration",
        "20",
        "pipe:1",
      ],
      { stdio: ["ignore", "pipe", "ignore"] }, // createFFmpegStream leaves two pipes open per song
    )
    const logFailure = (error: Error) =>
      logger.error(`ffmpeg failed for ${track.title}`, error)
    ffmpeg.on("error", logFailure)
    ffmpeg.on("exit", (code, signal) => {
      if (code !== 0 && !ffmpeg.killed) {
        logFailure(
          new Error(`ffmpeg exited with code ${code}, signal ${signal}`),
        )
      }
    })
    const song = new ClosesWithReader()
    pipeline(ffmpeg.stdout, song, (error) => {
      if (!error) return
      ffmpeg.kill("SIGKILL")
      if (error.code !== "ERR_STREAM_PREMATURE_CLOSE") {
        logFailure(error)
      }
    })
    return { $fmt: StreamType.OggOpus, stream: song }
  }

  // discord-player calls this method when it wants some tracks for autoplay mode.
  override async getRelatedTracks(
    track: Track,
    history: GuildQueueHistory,
  ): Promise<ExtractorInfo> {
    const played = new Set(history.tracks.data.map(({ url }) => url))
    const candidates = this.toTracks(
      await getSimilarSongs(idFromLink(track.url)),
    )
    const related =
      candidates.find(({ url }) => !played.has(url)) ?? candidates.at(0)
    return this.createResponse(null, related ? [related] : [])
  }

  private async firstHit(
    text: string,
    context: ExtractorSearchContext,
  ): Promise<ExtractorInfo> {
    const [track] = this.toTracks(await searchSongs(text), context)
    return this.createResponse(null, track ? [track] : [])
  }

  private async album(
    link: string,
    context: ExtractorSearchContext,
  ): Promise<ExtractorInfo> {
    const { album, songs } = await getAlbumWithSongs(idFromLink(link))
    const tracks = this.toTracks(songs, context, album.picUrl)
    return this.createResponse(
      new Playlist(this.context.player, {
        tracks,
        title: album.name,
        description: album.description ?? "",
        thumbnail: album.picUrl,
        source: "arbitrary",
        type: "album",
        author: {
          name: tracks.at(0)?.author ?? album.artists[0].name,
          url: `${album.publishTime}`,
        },
        id: String(album.id),
        url: `${ALBUM_LINK}${album.id}`,
      }),
      tracks,
    )
  }

  private async playlist(
    link: string,
    context: ExtractorSearchContext,
  ): Promise<ExtractorInfo> {
    const { playlist, songs } = await getPlaylistWithSongs(idFromLink(link))
    const tracks = this.toTracks(songs, context)
    return this.createResponse(
      new Playlist(this.context.player, {
        tracks,
        title: playlist.name,
        description: playlist.description ?? "",
        thumbnail: playlist.coverImgUrl,
        type: "playlist",
        source: "arbitrary",
        author: {
          name: playlist.creator?.nickname ?? "",
          url: playlist.creator?.avatarUrl ?? "",
        },
        id: String(playlist.id),
        url: `${PLAYLIST_LINK}${playlist.id}`,
      }),
      tracks,
    )
  }

  private toTracks(
    songs: NeteaseSong[],
    context?: ExtractorSearchContext,
    thumbnail?: string,
  ): Track[] {
    return songs.flatMap((song) => {
      const artist = song.ar?.[0]
      if (!artist || !song.al) {
        logger.warn(
          `Skipped NetEase song ${song.id} without an artist or album`,
        )
        return []
      }
      return new Track(this.context.player, {
        title: song.name,
        url: `${SONG_LINK}${song.id}`,
        duration: millisecondsToTimeString(song.dt),
        thumbnail: thumbnail ?? song.al.picUrl,
        author: artist.name,
        requestedBy: context?.requestedBy,
        source: "arbitrary",
        queryType: context?.type ?? QueryType.AUTO,
        metadata: song,
        requestMetadata: () => Promise.resolve(song),
      })
    })
  }
}
