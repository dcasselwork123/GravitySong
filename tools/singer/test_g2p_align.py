"""
Comprehensive unit tests for tools/singer/g2p_align.py.
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

# Ensure tools/singer is importable regardless of working directory
SINGER_DIR = Path(__file__).resolve().parent
if str(SINGER_DIR) not in sys.path:
    sys.path.insert(0, str(SINGER_DIR))

from g2p_align import (  # noqa: E402
    BUILTIN_WORD_DICT,
    SOULX_EN_PHONES,
    WordG2PAligner,
    is_legal_onset,
    is_vowel_phone,
    split_phonemes_into_syllables,
)

STOP_CONSONANTS = {"P", "B", "T", "D", "K", "G"}


def _assert_valid_soulx_tokens(tc: unittest.TestCase, phoneme_strs: list[str]) -> None:
    """Assert every output string is either <SP> or valid en_<P1>-<P2>-... tokens."""
    for item in phoneme_strs:
        if item == "<SP>":
            continue
        tc.assertTrue(
            item.startswith("en_"),
            f"Expected 'en_' prefix or '<SP>', got: {item!r}",
        )
        parts = item[3:].split("-")
        tc.assertTrue(len(parts) >= 1 and all(parts), f"Empty phoneme part in {item!r}")
        for part in parts:
            tc.assertIn(
                f"en_{part}",
                SOULX_EN_PHONES,
                f"Token 'en_{part}' (from {item!r}) is not in SoulX-Singer phoneset",
            )


class TestPhonesetAndDictionary(unittest.TestCase):
    def test_phoneset_matches_soulx_json_if_installed(self) -> None:
        self.assertEqual(len(SOULX_EN_PHONES), 70)
        candidates = [
            SINGER_DIR / "SoulX-Singer" / "soulxsinger" / "utils" / "phoneme" / "phone_set.json",
            Path(r"E:\Dev\Disco Live Coder\tools\singer\SoulX-Singer\soulxsinger\utils\phoneme\phone_set.json"),
        ]
        for path in candidates:
            if path.is_file():
                with path.open("r", encoding="utf-8") as f:
                    phoneset = json.load(f)
                expected = {p for p in phoneset if isinstance(p, str) and p.startswith("en_")}
                self.assertEqual(SOULX_EN_PHONES, expected)
                return

    def test_all_builtin_dict_entries_are_valid_soulx_phones(self) -> None:
        required_words = [
            "ooh", "aah", "yeah", "nah", "la", "da",
            "gonna", "wanna", "gotta", "ain't",
            "neon", "sandman", "mister", "tonight", "dancing",
            "happen", "forever", "baby", "fire", "higher",
            "desire", "choir", "rhythm",
        ]
        for w in required_words:
            self.assertIn(w, BUILTIN_WORD_DICT, f"Missing required word {w!r} in BUILTIN_WORD_DICT")

        for word, phones in BUILTIN_WORD_DICT.items():
            self.assertTrue(len(phones) > 0, f"Empty phones for {word!r}")
            for p in phones:
                self.assertIn(
                    f"en_{p}",
                    SOULX_EN_PHONES,
                    f"Invalid phone {p!r} for built-in word {word!r}",
                )

    def test_validate_phoneme_normalizes_and_sanitizes(self) -> None:
        aligner = WordG2PAligner(use_g2p=False)
        self.assertEqual(aligner.validate_phoneme("<SP>"), "<SP>")
        self.assertEqual(aligner.validate_phoneme("<AP>"), "<SP>")
        self.assertEqual(aligner.validate_phoneme("en_HH-AE1"), "en_HH-AE1")
        self.assertEqual(aligner.validate_phoneme("hh-ae1"), "en_HH-AE1")
        self.assertEqual(aligner.validate_phoneme("en_AH"), "en_AH0")
        self.assertEqual(aligner.validate_phoneme("en_INVALID-B-AE1-999"), "en_B-AE1")
        self.assertEqual(aligner.validate_phoneme("???"), "en_AH1")
        self.assertEqual(aligner.validate_phoneme(""), "en_AH1")


class TestMaximalOnsetPrinciple(unittest.TestCase):
    def test_vowel_and_onset_helpers(self) -> None:
        self.assertTrue(is_vowel_phone("AE1"))
        self.assertTrue(is_vowel_phone("AH0"))
        self.assertTrue(is_vowel_phone("UW"))
        self.assertFalse(is_vowel_phone("P"))
        self.assertFalse(is_vowel_phone("NG"))

        self.assertTrue(is_legal_onset([]))
        self.assertTrue(is_legal_onset(["P"]))
        self.assertFalse(is_legal_onset(["NG"]))
        self.assertTrue(is_legal_onset(["S", "T"]))
        self.assertTrue(is_legal_onset(["T", "R"]))
        self.assertFalse(is_legal_onset(["N", "S"]))
        self.assertFalse(is_legal_onset(["D", "M"]))
        self.assertTrue(is_legal_onset(["S", "T", "R"]))
        self.assertFalse(is_legal_onset(["K", "T", "R"]))

    def test_mop_splits_classic_words(self) -> None:
        # happen: HH AE1 P AH0 N -> HH-AE1 | P-AH0-N
        self.assertEqual(
            split_phonemes_into_syllables(["HH", "AE1", "P", "AH0", "N"]),
            [["HH", "AE1"], ["P", "AH0", "N"]],
        )
        # sandman: S AE1 N D M AE2 N -> S-AE1-N-D | M-AE2-N
        self.assertEqual(
            split_phonemes_into_syllables(["S", "AE1", "N", "D", "M", "AE2", "N"]),
            [["S", "AE1", "N", "D"], ["M", "AE2", "N"]],
        )
        # mister: M IH1 S T ER0 -> M-IH1 | S-T-ER0 (ST is a legal onset)
        self.assertEqual(
            split_phonemes_into_syllables(["M", "IH1", "S", "T", "ER0"]),
            [["M", "IH1"], ["S", "T", "ER0"]],
        )
        # dancing: D AE1 N S IH0 NG -> D-AE1-N | S-IH0-NG (NS is illegal, S is legal)
        self.assertEqual(
            split_phonemes_into_syllables(["D", "AE1", "N", "S", "IH0", "NG"]),
            [["D", "AE1", "N"], ["S", "IH0", "NG"]],
        )
        # singing: S IH1 NG IH0 NG -> S-IH1-NG | IH0-NG (NG cannot be an onset)
        self.assertEqual(
            split_phonemes_into_syllables(["S", "IH1", "NG", "IH0", "NG"]),
            [["S", "IH1", "NG"], ["IH0", "NG"]],
        )
        # electric: IH0 L EH1 K T R IH0 K -> IH0 | L-EH1-K | T-R-IH0-K
        self.assertEqual(
            split_phonemes_into_syllables(["IH0", "L", "EH1", "K", "T", "R", "IH0", "K"]),
            [["IH0"], ["L", "EH1", "K"], ["T", "R", "IH0", "K"]],
        )
        # extraordinary: IH0 K S T R AO1 R D AH0 N EH2 R IY0 -> STR stays together
        self.assertEqual(
            split_phonemes_into_syllables(
                ["IH0", "K", "S", "T", "R", "AO1", "R", "D", "AH0", "N", "EH2", "R", "IY0"]
            ),
            [
                ["IH0", "K"],
                ["S", "T", "R", "AO1", "R"],
                ["D", "AH0"],
                ["N", "EH2"],
                ["R", "IY0"],
            ],
        )
        # neon: N IY1 AA0 N -> hiatus splits between vowels
        self.assertEqual(
            split_phonemes_into_syllables(["N", "IY1", "AA0", "N"]),
            [["N", "IY1"], ["AA0", "N"]],
        )


class TestWordToSyllablePhonemes(unittest.TestCase):
    def setUp(self) -> None:
        self.aligner = WordG2PAligner()

    def test_lazy_loading_and_fallback(self) -> None:
        aligner = WordG2PAligner()
        self.assertFalse(aligner._g2p_loaded)

        # Built-in word should not trigger g2p_en load
        res = aligner.word_to_syllable_phonemes("happen", 2)
        self.assertEqual(res, ["en_HH-AE1", "en_P-AH0-N"])
        self.assertFalse(aligner._g2p_loaded)

        # Out-of-dict word with use_g2p=False uses clean orthographic fallback
        no_g2p = WordG2PAligner(use_g2p=False)
        fb = no_g2p.word_to_syllable_phonemes("sunshine", 2)
        self.assertEqual(len(fb), 2)
        _assert_valid_soulx_tokens(self, fb)

        # Broken g2p backend degrades cleanly without raising
        def broken_g2p(_word: str) -> list[str]:
            raise RuntimeError("boom")

        broken = WordG2PAligner(g2p=broken_g2p)
        fb2 = broken.word_to_syllable_phonemes("sunshine", 2)
        self.assertEqual(len(fb2), 2)
        _assert_valid_soulx_tokens(self, fb2)

    def test_problematic_words_aligned_accurately(self) -> None:
        cases = {
            ("happen", 2): ["en_HH-AE1", "en_P-AH0-N"],
            ("sandman", 2): ["en_S-AE1-N-D", "en_M-AE2-N"],
            ("mister", 2): ["en_M-IH1", "en_S-T-ER0"],
            ("tonight", 2): ["en_T-AH0", "en_N-AY1-T"],
            ("dancing", 2): ["en_D-AE1-N", "en_S-IH0-NG"],
            ("forever", 3): ["en_F-ER0", "en_EH1", "en_V-ER0"],
            ("baby", 2): ["en_B-EY1", "en_B-IY0"],
            ("neon", 2): ["en_N-IY1", "en_AA0-N"],
            ("fire", 2): ["en_F-AY1", "en_ER0"],
            ("higher", 2): ["en_HH-AY1", "en_ER0"],
            ("desire", 3): ["en_D-IH0", "en_Z-AY1", "en_ER0"],
            ("choir", 2): ["en_K-W-AY1", "en_ER0"],
            ("rhythm", 2): ["en_R-IH1", "en_DH-AH0-M"],
            ("gonna", 2): ["en_G-AA1", "en_N-AH0"],
            ("wanna", 2): ["en_W-AA1", "en_N-AH0"],
            ("gotta", 2): ["en_G-AA1", "en_T-AH0"],
            ("ain't", 1): ["en_EY1-N-T"],
            ("ooh", 1): ["en_UW1"],
            ("aah", 1): ["en_AA1"],
            ("yeah", 1): ["en_Y-AE1"],
            ("nah", 1): ["en_N-AA1"],
            ("la", 1): ["en_L-AA1"],
            ("da", 1): ["en_D-AA1"],
        }
        for (word, count), expected in cases.items():
            actual = self.aligner.word_to_syllable_phonemes(word, count)
            self.assertEqual(actual, expected, f"Mismatch for {word!r} ({count})")
            _assert_valid_soulx_tokens(self, actual)

    def test_out_of_dict_words_with_g2p_en(self) -> None:
        words_and_counts = [
            ("beautiful", 3),
            ("melody", 3),
            ("paradise", 3),
            ("electric", 3),
            ("together", 3),
            ("midnight", 2),
            ("sunshine", 2),
            ("heartbeat", 2),
            ("singing", 2),
            ("extraordinary", 5),
            ("whispering", 3),
        ]
        for word, count in words_and_counts:
            res = self.aligner.word_to_syllable_phonemes(word, count)
            self.assertEqual(len(res), count, f"Wrong syllable count for {word!r}: {res}")
            _assert_valid_soulx_tokens(self, res)

    def test_melisma_repeats_vowel_not_stop_consonants(self) -> None:
        # Single-syllable word with onset + coda: "night" -> N-AY1, AY1, AY1-T
        night_3 = self.aligner.word_to_syllable_phonemes("night", 3)
        self.assertEqual(night_3, ["en_N-AY1", "en_AY1", "en_AY1-T"])
        _assert_valid_soulx_tokens(self, night_3)

        # Stop-initial single-syllable word: "time" -> T-AY1, AY1, AY1-M (no repeated T)
        time_3 = self.aligner.word_to_syllable_phonemes("time", 3)
        self.assertEqual(len(time_3), 3)
        self.assertTrue(time_3[0].startswith("en_T-"))
        for extra_syl in time_3[1:]:
            first_phone = extra_syl[3:].split("-")[0]
            self.assertNotIn(
                first_phone,
                STOP_CONSONANTS,
                f"Melisma syllable repeated stop consonant: {time_3}",
            )
            self.assertTrue(is_vowel_phone(first_phone))
        _assert_valid_soulx_tokens(self, time_3)

        # Open vocables
        self.assertEqual(
            self.aligner.word_to_syllable_phonemes("ooh", 3),
            ["en_UW1", "en_UW1", "en_UW1"],
        )
        self.assertEqual(
            self.aligner.word_to_syllable_phonemes("la", 3),
            ["en_L-AA1", "en_AA1", "en_AA1"],
        )

        # Multi-syllable word melisma lands on stressed syllable
        self.assertEqual(
            self.aligner.word_to_syllable_phonemes("tonight", 3),
            ["en_T-AH0", "en_N-AY1", "en_AY1-T"],
        )
        self.assertEqual(
            self.aligner.word_to_syllable_phonemes("happen", 3),
            ["en_HH-AE1", "en_AE1", "en_P-AH0-N"],
        )

    def test_compression_merges_adjacent_unstressed_cleanly(self) -> None:
        # fire: 2 -> 1
        self.assertEqual(
            self.aligner.word_to_syllable_phonemes("fire", 1),
            ["en_F-AY1-ER0"],
        )
        # desire: 3 (D-IH0, Z-AY1, ER0) -> 2 (D-IH0, Z-AY1-ER0)
        self.assertEqual(
            self.aligner.word_to_syllable_phonemes("desire", 2),
            ["en_D-IH0", "en_Z-AY1-ER0"],
        )
        # forever: 3 -> 2, preserving all phonemes in order
        forev_2 = self.aligner.word_to_syllable_phonemes("forever", 2)
        self.assertEqual(len(forev_2), 2)
        flat = [p for s in forev_2 for p in s[3:].split("-")]
        self.assertEqual(flat, ["F", "ER0", "EH1", "V", "ER0"])
        _assert_valid_soulx_tokens(self, forev_2)

        # extraordinary: 5 -> 3, preserving all phonemes in order
        extra_3 = self.aligner.word_to_syllable_phonemes("extraordinary", 3)
        self.assertEqual(len(extra_3), 3)
        _assert_valid_soulx_tokens(self, extra_3)

    def test_edge_cases_punctuation_apostrophes_hyphens_and_zero(self) -> None:
        self.assertEqual(self.aligner.word_to_syllable_phonemes("tonight", 0), [])
        self.assertEqual(self.aligner.word_to_syllable_phonemes("tonight", -1), [])
        self.assertEqual(self.aligner.word_to_syllable_phonemes("", 2), ["en_AH1", "en_AH1"])
        self.assertEqual(self.aligner.word_to_syllable_phonemes("...", 1), ["en_AH1"])

        # Curly apostrophe & punctuation
        self.assertEqual(
            self.aligner.word_to_syllable_phonemes("Ain\u2019t!", 1),
            ["en_EY1-N-T"],
        )
        self.assertEqual(
            self.aligner.word_to_syllable_phonemes("TONIGHT,", 2),
            ["en_T-AH0", "en_N-AY1-T"],
        )

        # Hyphenated compound word
        hip_hop = self.aligner.word_to_syllable_phonemes("hip-hop", 2)
        self.assertEqual(len(hip_hop), 2)
        _assert_valid_soulx_tokens(self, hip_hop)


class TestAlignSyllableSequence(unittest.TestCase):
    def setUp(self) -> None:
        self.aligner = WordG2PAligner()

    def test_full_phrase_with_word_metadata_and_breaths(self) -> None:
        seq = [
            {"text": "mis", "word": "mister", "pitch": 64, "durationSec": 0.25},
            {"text": "ter", "word": "mister", "pitch": 67, "durationSec": 0.25},
            {"text": "sand", "word": "sandman", "pitch": 69, "durationSec": 0.25},
            {"text": "man", "word": "sandman", "pitch": 71, "durationSec": 0.25},
            {"text": "<SP>", "isBreath": True, "pitch": 0, "durationSec": 0.20},
            {"text": "hap", "word": "happen", "pitch": 69, "durationSec": 0.25},
            {"text": "pen", "word": "happen", "pitch": 67, "durationSec": 0.25},
            {"text": "to", "word": "tonight", "pitch": 64, "durationSec": 0.25},
            {"text": "night", "word": "tonight", "pitch": 67, "durationSec": 0.50},
            {"text": "<SP>", "pitch": 0, "durationSec": 0.30},
        ]
        result = self.aligner.align_syllable_sequence(seq)
        self.assertEqual(
            result,
            [
                "en_M-IH1",
                "en_S-T-ER0",
                "en_S-AE1-N-D",
                "en_M-AE2-N",
                "<SP>",
                "en_HH-AE1",
                "en_P-AH0-N",
                "en_T-AH0",
                "en_N-AY1-T",
                "<SP>",
            ],
        )
        _assert_valid_soulx_tokens(self, result)

    def test_repeated_identical_words_with_word_index_or_syllable_index(self) -> None:
        # "baby baby" distinguished by wordIndex
        seq_word_idx = [
            {"text": "ba", "word": "baby", "wordIndex": 0},
            {"text": "by", "word": "baby", "wordIndex": 0},
            {"text": "ba", "word": "baby", "wordIndex": 1},
            {"text": "by", "word": "baby", "wordIndex": 1},
        ]
        self.assertEqual(
            self.aligner.align_syllable_sequence(seq_word_idx),
            ["en_B-EY1", "en_B-IY0", "en_B-EY1", "en_B-IY0"],
        )

        # "baby baby" distinguished by syllableIndex reset to 0
        seq_syl_idx = [
            {"text": "ba", "word": "baby", "syllableIndex": 0},
            {"text": "by", "word": "baby", "syllableIndex": 1},
            {"text": "ba", "word": "baby", "syllableIndex": 0},
            {"text": "by", "word": "baby", "syllableIndex": 1},
        ]
        self.assertEqual(
            self.aligner.align_syllable_sequence(seq_syl_idx),
            ["en_B-EY1", "en_B-IY0", "en_B-EY1", "en_B-IY0"],
        )

        # "baby baby" distinguished by wordSyllableCount
        seq_count = [
            {"text": "ba", "word": "baby", "wordSyllableCount": 2},
            {"text": "by", "word": "baby", "wordSyllableCount": 2},
            {"text": "ba", "word": "baby", "wordSyllableCount": 2},
            {"text": "by", "word": "baby", "wordSyllableCount": 2},
        ]
        self.assertEqual(
            self.aligner.align_syllable_sequence(seq_count),
            ["en_B-EY1", "en_B-IY0", "en_B-EY1", "en_B-IY0"],
        )

    def test_fallback_without_word_metadata_and_explicit_phoneme_override(self) -> None:
        seq = [
            {"text": "ooh"},
            {"text": "yeah"},
            {"text": "custom", "phoneme": "en_K-AH1-S-T-AH0-M"},
            {"text": "breath", "isBreath": True},
            {"text": "la"},
        ]
        result = self.aligner.align_syllable_sequence(seq)
        self.assertEqual(
            result,
            ["en_UW1", "en_Y-AE1", "en_K-AH1-S-T-AH0-M", "<SP>", "en_L-AA1"],
        )
        _assert_valid_soulx_tokens(self, result)

    def test_empty_sequence(self) -> None:
        self.assertEqual(self.aligner.align_syllable_sequence([]), [])


if __name__ == "__main__":
    unittest.main()
