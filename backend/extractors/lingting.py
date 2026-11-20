"""聆听音乐（share.lingtingmusic.com）分享链接提取器。

支持两种分享页：
- 歌曲页：/song?song_id=xxx   -> GET /api/v1/music/detail?songId=xxx
- 视频页：/video?video_id=xxx -> GET /api/v1/video/detail?videoId=xxx
"""

from __future__ import annotations

from urllib.parse import parse_qs, urlparse

from backend.extractors.base import BaseExtractor
from backend.utils import guess_mime_type

_SHARE_HOST = "share.lingtingmusic.com"
_API_BASE = "https://share.lingtingmusic.com/api/v1"


class UnsupportedLinkError(ValueError):
    """分享链接格式不受支持。"""


def parse_share_url(page_url: str) -> tuple[str, str]:
    """解析分享链接，返回 (页面类型 song|video, 资源 ID)。"""
    parsed = urlparse(page_url)
    if parsed.netloc != _SHARE_HOST:
        raise UnsupportedLinkError(f"不支持的站点域名：{parsed.netloc}")

    path = parsed.path.rstrip("/")
    query = parse_qs(parsed.query)

    if path == "/song":
        resource_id = query.get("song_id", [None])[0]
        if not resource_id:
            raise UnsupportedLinkError("歌曲链接缺少 song_id 参数")
        return "song", resource_id

    if path == "/video":
        resource_id = query.get("video_id", [None])[0]
        if not resource_id:
            raise UnsupportedLinkError("视频链接缺少 video_id 参数")
        return "video", resource_id

    raise UnsupportedLinkError(f"暂不支持的页面路径：{path or '/'}")


class LingtingMusicExtractor(BaseExtractor):
    """聆听音乐站点提取器。"""

    name = "lingtingmusic"
    allowed_download_hosts = frozenset(
        {
            "resource.lingtingmusic.com",
            "listen-to-heart-1320693856.cos.ap-nanjing.myqcloud.com",
        }
    )

    @classmethod
    def can_handle(cls, page_url: str) -> bool:
        try:
            parse_share_url(page_url)
        except (UnsupportedLinkError, ValueError):
            return False
        return True

    def extract(self, page_url: str, client) -> tuple[str, list[dict]]:
        page_type, resource_id = parse_share_url(page_url)
        if page_type == "song":
            raw = client.get_json(
                f"{_API_BASE}/music/detail", params={"songId": resource_id}
            )
            return "song", [self.normalize_song(raw, page_url)]
        raw = client.get_json(
            f"{_API_BASE}/video/detail", params={"videoId": resource_id}
        )
        return "video", [self.normalize_video(raw, page_url)]

    # ------------------------------------------------------------------
    # 归一化：把上游字段映射为统一的媒体条目结构（纯函数，便于单测）
    # ------------------------------------------------------------------

    @classmethod
    def normalize_song(cls, raw: dict, page_url: str) -> dict:
        audio_link = raw.get("audioLink")
        if not audio_link:
            raise ValueError("该歌曲没有可下载的音频资源")

        song_id = raw.get("songId")
        return {
            "id": f"lingting-song-{song_id}",
            "media_type": "audio",
            "title": raw.get("songName") or f"歌曲 {song_id}",
            "artist": raw.get("singerName") or "未知艺术家",
            "cover": raw.get("songCoverImage"),
            "page_url": page_url,
            "download_url": audio_link,
            "format": audio_link.rsplit(".", 1)[-1].lower() if "." in audio_link else "",
            "mime_type": guess_mime_type(audio_link, "audio/mpeg"),
            "size_bytes": None,
            "size_text": None,
            "download_allowed": bool(raw.get("isDownload", 1)),
            "extra": {
                "album_id": raw.get("albumId"),
                "lyric_url": raw.get("lyric"),
                "video_id": raw.get("videoId"),
            },
        }

    @classmethod
    def normalize_video(cls, raw: dict, page_url: str) -> dict:
        video_link = raw.get("videoLink")
        if not video_link:
            raise ValueError("该视频没有可下载的视频资源")

        video_id = raw.get("id")
        return {
            "id": f"lingting-video-{video_id}",
            "media_type": "video",
            "title": raw.get("name") or f"视频 {video_id}",
            "artist": raw.get("singerName") or "未知艺术家",
            "cover": raw.get("videoCoverLink"),
            "page_url": page_url,
            "download_url": video_link,
            "format": video_link.rsplit(".", 1)[-1].lower() if "." in video_link else "",
            "mime_type": guess_mime_type(video_link, "video/mp4"),
            "size_bytes": None,
            "size_text": None,
            "download_allowed": True,
            "extra": {
                "play_count": raw.get("playCount"),
                "like_count": raw.get("likeCount"),
                "collect_count": raw.get("collectCount"),
                "download_count": raw.get("downloadCount"),
                "create_date": raw.get("createDate"),
            },
        }
