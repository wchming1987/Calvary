"""提取器与工具函数的单元测试（纯逻辑，不发起网络请求）。"""

import unittest

from backend.extractors import find_extractor
from backend.extractors.lingting import (
    LingtingMusicExtractor,
    parse_share_url,
)
from backend.utils import humanize_size, sanitize_filename


SONG_PAGE_URL = "https://share.lingtingmusic.com/song?song_id=10077"
VIDEO_PAGE_URL = "https://share.lingtingmusic.com/video?video_id=1"

SONG_RAW = {
    "songId": 10077,
    "songName": "献上感恩的心",
    "songCoverImage": "https://resource.lingtingmusic.com/album/x.jpg",
    "singerId": 101,
    "singerName": "常用诗歌本",
    "lyric": "https://listen-to-heart-1320693856.cos.ap-nanjing.myqcloud.com/music/voice/10077.lrc",
    "audioLink": "https://resource.lingtingmusic.com/music/voice/10077.mp3",
    "videoId": None,
    "albumId": 889,
    "isDownload": 1,
}

VIDEO_RAW = {
    "id": 1,
    "name": "這位奇妙嬰孩是誰",
    "videoLink": "https://resource.lingtingmusic.com/video/demo.mp4",
    "videoCoverLink": "https://resource.lingtingmusic.com/video/cover/demo.png",
    "singerName": "小羊诗歌",
    "singerAvatar": "https://resource.lingtingmusic.com/singer/x.jpg",
    "singerId": 41,
    "playCount": 6236,
    "likeCount": 180,
    "collectCount": 3943,
    "downloadCount": 27,
    "createDate": "2023-12-11",
}


class TestParseShareUrl(unittest.TestCase):
    def test_song_url(self):
        kind, resource_id = parse_share_url(SONG_PAGE_URL)
        self.assertEqual(kind, "song")
        self.assertEqual(resource_id, "10077")

    def test_video_url(self):
        kind, resource_id = parse_share_url(VIDEO_PAGE_URL)
        self.assertEqual(kind, "video")
        self.assertEqual(resource_id, "1")

    def test_url_with_extra_params_and_anchor(self):
        url = "https://share.lingtingmusic.com/song?song_id=88&from=timeline#frag"
        kind, resource_id = parse_share_url(url)
        self.assertEqual(kind, "song")
        self.assertEqual(resource_id, "88")

    def test_unsupported_path_raises(self):
        with self.assertRaises(ValueError):
            parse_share_url("https://share.lingtingmusic.com/album?id=1")

    def test_missing_param_raises(self):
        with self.assertRaises(ValueError):
            parse_share_url("https://share.lingtingmusic.com/song")

    def test_foreign_host_raises(self):
        with self.assertRaises(ValueError):
            parse_share_url("https://example.com/song?song_id=1")


class TestSongNormalization(unittest.TestCase):
    def test_normalize_song_shape(self):
        item = LingtingMusicExtractor.normalize_song(SONG_RAW, SONG_PAGE_URL)

        self.assertEqual(item["id"], "lingting-song-10077")
        self.assertEqual(item["media_type"], "audio")
        self.assertEqual(item["title"], "献上感恩的心")
        self.assertEqual(item["artist"], "常用诗歌本")
        self.assertEqual(item["cover"], SONG_RAW["songCoverImage"])
        self.assertEqual(item["page_url"], SONG_PAGE_URL)
        self.assertEqual(item["download_url"], SONG_RAW["audioLink"])
        self.assertEqual(item["format"], "mp3")
        self.assertEqual(item["mime_type"], "audio/mpeg")
        self.assertTrue(item["download_allowed"])
        self.assertEqual(item["extra"]["album_id"], 889)
        self.assertEqual(item["extra"]["lyric_url"], SONG_RAW["lyric"])

    def test_download_disabled_when_flag_is_zero(self):
        raw = dict(SONG_RAW, isDownload=0)
        item = LingtingMusicExtractor.normalize_song(raw, SONG_PAGE_URL)
        self.assertFalse(item["download_allowed"])

    def test_missing_audio_link_raises(self):
        raw = dict(SONG_RAW, audioLink=None)
        with self.assertRaises(ValueError):
            LingtingMusicExtractor.normalize_song(raw, SONG_PAGE_URL)


class TestVideoNormalization(unittest.TestCase):
    def test_normalize_video_shape(self):
        item = LingtingMusicExtractor.normalize_video(VIDEO_RAW, VIDEO_PAGE_URL)

        self.assertEqual(item["id"], "lingting-video-1")
        self.assertEqual(item["media_type"], "video")
        self.assertEqual(item["title"], "這位奇妙嬰孩是誰")
        self.assertEqual(item["artist"], "小羊诗歌")
        self.assertEqual(item["cover"], VIDEO_RAW["videoCoverLink"])
        self.assertEqual(item["page_url"], VIDEO_PAGE_URL)
        self.assertEqual(item["download_url"], VIDEO_RAW["videoLink"])
        self.assertEqual(item["format"], "mp4")
        self.assertEqual(item["mime_type"], "video/mp4")
        self.assertTrue(item["download_allowed"])
        self.assertEqual(item["extra"]["play_count"], 6236)
        self.assertEqual(item["extra"]["create_date"], "2023-12-11")


class TestUtils(unittest.TestCase):
    def test_sanitize_filename_removes_path_separators(self):
        self.assertEqual(sanitize_filename("../a/b:c?.mp3"), "a-b-c.mp3")

    def test_sanitize_filename_unicode_kept(self):
        self.assertEqual(sanitize_filename("献上感恩的心.mp3"), "献上感恩的心.mp3")

    def test_humanize_size(self):
        self.assertEqual(humanize_size(0), "0 B")
        self.assertEqual(humanize_size(1023), "1023 B")
        self.assertEqual(humanize_size(2009416), "1.92 MB")
        self.assertIsNone(humanize_size(None))


class TestExtractorRegistry(unittest.TestCase):
    def test_registry_matches_lingting_host(self):
        extractor = find_extractor(SONG_PAGE_URL)
        self.assertIsInstance(extractor, LingtingMusicExtractor)

    def test_registry_returns_none_for_unknown_host(self):
        self.assertIsNone(find_extractor("https://example.com/watch?v=1"))


if __name__ == "__main__":
    unittest.main()
