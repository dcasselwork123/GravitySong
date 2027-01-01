"""
Word-level English G2P (grapheme-to-phoneme) and syllable-to-phoneme alignment
for SoulX-Singer.

Solves the pronunciation errors caused by running g2p_en on split orthographic
syllable fragments (e.g. "hap"+"pen", "sand"+"man", "mis"+"ter", "to"+"night").
Instead, this module runs G2P on the full word, syllabifies the resulting
ARPAbet sequence using the English Maximal Onset Principle (MOP), adjusts the
syllable count for melismas or elisions, and validates every token against
SoulX-Singer's English phoneset.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple

# Exact 70 English phoneme tokens from SoulX-Singer's
# soulxsinger/utils/phoneme/phone_set.json.
SOULX_EN_PHONES: frozenset[str] = frozenset(
    {
        "en_AA0", "en_AA1", "en_AA2",
        "en_AE0", "en_AE1", "en_AE2",
        "en_AH0", "en_AH1", "en_AH2",
        "en_AO0", "en_AO1", "en_AO2",
        "en_AW0", "en_AW1", "en_AW2",
        "en_AY0", "en_AY1", "en_AY2",
        "en_B", "en_CH", "en_D", "en_DH",
        "en_EH0", "en_EH1", "en_EH2",
        "en_ER0", "en_ER1", "en_ER2",
        "en_EY0", "en_EY1", "en_EY2",
        "en_F", "en_G", "en_HH",
        "en_IH0", "en_IH1", "en_IH2",
        "en_IY0", "en_IY1", "en_IY2",
        "en_JH", "en_K", "en_L", "en_M", "en_N", "en_NG",
        "en_OW0", "en_OW1", "en_OW2",
        "en_OY0", "en_OY1", "en_OY2",
        "en_P", "en_R", "en_S", "en_SH", "en_T", "en_TH",
        "en_UH0", "en_UH1", "en_UH2",
        "en_UW", "en_UW0", "en_UW1", "en_UW2",
        "en_V", "en_W", "en_Y", "en_Z", "en_ZH",
    }
)

VOWEL_BASES: frozenset[str] = frozenset(
    {
        "AA", "AE", "AH", "AO", "AW", "AY",
        "EH", "ER", "EY",
        "IH", "IY",
        "OW", "OY",
        "UH", "UW",
    }
)

CONSONANT_PHONES: frozenset[str] = frozenset(
    {
        "B", "CH", "D", "DH", "F", "G", "HH", "JH",
        "K", "L", "M", "N", "NG", "P", "R", "S",
        "SH", "T", "TH", "V", "W", "Y", "Z", "ZH",
    }
)

# Legal English 2-consonant syllable onsets (ARPAbet) for Maximal Onset Principle.
LEGAL_ONSETS_2: frozenset[Tuple[str, str]] = frozenset(
    {
        # Stop + liquid / glide
        ("P", "L"), ("P", "R"), ("P", "Y"),
        ("B", "L"), ("B", "R"), ("B", "Y"),
        ("T", "R"), ("T", "W"), ("T", "Y"),
        ("D", "R"), ("D", "W"), ("D", "Y"),
        ("K", "L"), ("K", "R"), ("K", "W"), ("K", "Y"),
        ("G", "L"), ("G", "R"), ("G", "W"), ("G", "Y"),
        # Fricative + liquid / glide
        ("F", "L"), ("F", "R"), ("F", "Y"),
        ("V", "Y"),
        ("TH", "R"), ("TH", "W"),
        ("SH", "R"),
        ("HH", "Y"), ("HH", "W"),
        # s + stop / nasal / liquid / glide / fricative
        ("S", "P"), ("S", "T"), ("S", "K"),
        ("S", "M"), ("S", "N"),
        ("S", "L"), ("S", "W"), ("S", "Y"), ("S", "F"),
        # Nasal / liquid + palatal glide (e.g. music, new, view)
        ("M", "Y"), ("N", "Y"), ("L", "Y"), ("Z", "Y"),
    }
)

# Legal English 3-consonant syllable onsets (ARPAbet): s + voiceless stop + liquid/glide.
LEGAL_ONSETS_3: frozenset[Tuple[str, str, str]] = frozenset(
    {
        ("S", "P", "L"), ("S", "P", "R"), ("S", "P", "Y"),
        ("S", "T", "R"), ("S", "T", "Y"),
        ("S", "K", "L"), ("S", "K", "R"), ("S", "K", "W"), ("S", "K", "Y"),
    }
)

# Built-in singing/pop dictionary (lowercase key -> ARPAbet phoneme tuple).
# Guarantees accurate pronunciation for vocables, contractions, and common lyrics
# even when g2p_en is unavailable or disagrees on stylized singing words.
BUILTIN_WORD_DICT: Dict[str, Tuple[str, ...]] = {
    # Singing vocables & ad-libs
    "ooh": ("UW1",),
    "aah": ("AA1",),
    "ah": ("AA1",),
    "oh": ("OW1",),
    "uh": ("AH1",),
    "yeah": ("Y", "AE1"),
    "nah": ("N", "AA1"),
    "la": ("L", "AA1"),
    "da": ("D", "AA1"),
    "na": ("N", "AA1"),
    "hey": ("HH", "EY1"),
    "yo": ("Y", "OW1"),
    "whoa": ("W", "OW1"),
    "woah": ("W", "OW1"),
    "hmm": ("HH", "AH0", "M"),
    # Pop contractions & casual forms
    "gonna": ("G", "AA1", "N", "AH0"),
    "wanna": ("W", "AA1", "N", "AH0"),
    "gotta": ("G", "AA1", "T", "AH0"),
    "ain't": ("EY1", "N", "T"),
    "c'mon": ("K", "AH0", "M", "AA1", "N"),
    "gimme": ("G", "IH1", "M", "IY0"),
    "lemme": ("L", "EH1", "M", "IY0"),
    "kinda": ("K", "AY1", "N", "D", "AH0"),
    "outta": ("AW1", "T", "AH0"),
    "tryna": ("T", "R", "AY1", "N", "AH0"),
    "don't": ("D", "OW1", "N", "T"),
    "can't": ("K", "AE1", "N", "T"),
    "won't": ("W", "OW1", "N", "T"),
    "i'm": ("AY1", "M"),
    "you're": ("Y", "UH1", "R"),
    "we're": ("W", "IH1", "R"),
    "it's": ("IH1", "T", "S"),
    "let's": ("L", "EH1", "T", "S"),
    # Common lyric words prone to orthographic fragment mispronunciation
    "neon": ("N", "IY1", "AA0", "N"),
    "sandman": ("S", "AE1", "N", "D", "M", "AE2", "N"),
    "mister": ("M", "IH1", "S", "T", "ER0"),
    "tonight": ("T", "AH0", "N", "AY1", "T"),
    "dancing": ("D", "AE1", "N", "S", "IH0", "NG"),
    "happen": ("HH", "AE1", "P", "AH0", "N"),
    "forever": ("F", "ER0", "EH1", "V", "ER0"),
    "baby": ("B", "EY1", "B", "IY0"),
    "fire": ("F", "AY1", "ER0"),
    "higher": ("HH", "AY1", "ER0"),
    "desire": ("D", "IH0", "Z", "AY1", "ER0"),
    "choir": ("K", "W", "AY1", "ER0"),
    "rhythm": ("R", "IH1", "DH", "AH0", "M"),
}

ARPABET_TOKEN_RE = re.compile(r"^[A-Z]{1,2}[0-2]?$")
_CLEAN_WORD_RE = re.compile(r"[^a-zA-Z'\- ]+")

# Fallback orthographic letter-to-ARPAbet rules (used only when g2p_en is unavailable
# and the word is not in BUILTIN_WORD_DICT).
_FALLBACK_DIGRAPHS: Dict[str, Tuple[str, ...]] = {
    "ch": ("CH",),
    "sh": ("SH",),
    "th": ("TH",),
    "ph": ("F",),
    "wh": ("W",),
    "ng": ("NG",),
    "ck": ("K",),
    "qu": ("K", "W"),
    "ee": ("IY1",),
    "oo": ("UW1",),
    "ea": ("IY1",),
    "ai": ("EY1",),
    "ay": ("EY1",),
    "oa": ("OW1",),
    "ou": ("AW1",),
    "ow": ("OW1",),
    "oi": ("OY1",),
    "oy": ("OY1",),
    "au": ("AO1",),
    "aw": ("AO1",),
    "ar": ("AA1", "R"),
    "er": ("ER0",),
    "ir": ("ER1",),
    "ur": ("ER1",),
    "or": ("AO1", "R"),
}

_FALLBACK_LETTERS: Dict[str, Tuple[str, ...]] = {
    "a": ("AE1",),
    "b": ("B",),
    "c": ("K",),
    "d": ("D",),
    "e": ("EH1",),
    "f": ("F",),
    "g": ("G",),
    "h": ("HH",),
    "i": ("IH1",),
    "j": ("JH",),
    "k": ("K",),
    "l": ("L",),
    "m": ("M",),
    "n": ("N",),
    "o": ("AA1",),
    "p": ("P",),
    "q": ("K",),
    "r": ("R",),
    "s": ("S",),
    "t": ("T",),
    "u": ("AH1",),
    "v": ("V",),
    "w": ("W",),
    "x": ("K", "S"),
    "y": ("IY0",),
    "z": ("Z",),
}


def is_vowel_phone(phone: str) -> bool:
    """Return True if an ARPAbet token (without en_ prefix) is a vowel nucleus."""
    if not phone:
        return False
    if phone[-1] in "012":
        return phone[:-1] in VOWEL_BASES
    return phone in VOWEL_BASES


def phone_stress(phone: str) -> int:
    """
    Return stress weight of a single ARPAbet phoneme:
    2 = primary stress (*1), 1 = secondary stress (*2), 0 = unstressed or consonant.
    """
    if len(phone) >= 2 and phone[-1] == "1":
        return 2
    if len(phone) >= 2 and phone[-1] == "2":
        return 1
    return 0


def syllable_stress(phones: Sequence[str]) -> int:
    """Return the highest stress weight present in a syllable's phoneme sequence."""
    best = 0
    for p in phones:
        s = phone_stress(p)
        if s > best:
            best = s
    return best


def is_legal_onset(cluster: Sequence[str]) -> bool:
    """Return True if a consonant cluster is a legal English syllable onset."""
    n = len(cluster)
    if n == 0:
        return True
    if n == 1:
        # In English phonology, /ŋ/ (NG) cannot start a syllable.
        return cluster[0] in CONSONANT_PHONES and cluster[0] != "NG"
    if n == 2:
        return (cluster[0], cluster[1]) in LEGAL_ONSETS_2
    if n == 3:
        return (cluster[0], cluster[1], cluster[2]) in LEGAL_ONSETS_3
    return False


def split_phonemes_into_syllables(phonemes: Sequence[str]) -> List[List[str]]:
    """
    Split a word's ARPAbet phoneme list into syllables around vowel nuclei
    using the English Maximal Onset Principle (MOP).
    """
    phs = [p for p in phonemes if p]
    if not phs:
        return [["AH1"]]

    vowel_indices = [i for i, p in enumerate(phs) if is_vowel_phone(p)]
    if len(vowel_indices) <= 1:
        return [list(phs)]

    syllables: List[List[str]] = []
    # Syllable 0 starts at index 0 up through vowel_indices[0];
    # intervocalic consonants are split between coda of syllable i and onset of syllable i+1.
    current_start = 0
    for idx in range(len(vowel_indices) - 1):
        v_curr = vowel_indices[idx]
        v_next = vowel_indices[idx + 1]
        cluster = phs[v_curr + 1 : v_next]

        # Maximal Onset Principle: find the longest suffix of `cluster` that is a legal onset.
        onset_len = 0
        for candidate_len in range(min(3, len(cluster)), 0, -1):
            suffix = cluster[len(cluster) - candidate_len :]
            if is_legal_onset(suffix):
                onset_len = candidate_len
                break

        split_idx = v_next - onset_len
        syllables.append(list(phs[current_start:split_idx]))
        current_start = split_idx

    # Final syllable takes everything from current_start to the end of the word.
    syllables.append(list(phs[current_start:]))
    return syllables


def _expand_for_melisma(syllables: List[List[str]], target_count: int) -> List[List[str]]:
    """
    Expand syllable list to `target_count` (> len(syllables)) by sustaining/repeating
    the vowel nucleus on the most stressed syllable (or last syllable if tied).
    Initial consonants stay on the first part; trailing coda stays on the final part.
    """
    result = [list(s) for s in syllables]
    extra = target_count - len(result)
    if extra <= 0:
        return result

    # Pick the best syllable to carry the melisma: prefer primary stress (2),
    # then secondary stress (1), breaking ties toward the later syllable.
    best_idx = len(result) - 1
    best_score = -1
    for i, syl in enumerate(result):
        score = syllable_stress(syl)
        if score >= best_score:
            best_score = score
            best_idx = i

    target_syl = result[best_idx]
    vowel_positions = [i for i, p in enumerate(target_syl) if is_vowel_phone(p)]
    if not vowel_positions:
        # Fallback if syllable somehow has no vowel
        sustained = [target_syl[-1]] if target_syl else ["AH1"]
        expanded = [target_syl] + [list(sustained) for _ in range(extra)]
    else:
        v_idx = vowel_positions[-1]
        onset_plus_vowel = target_syl[: v_idx + 1]
        vowel = target_syl[v_idx]
        coda = target_syl[v_idx + 1 :]

        expanded = [onset_plus_vowel]
        for _ in range(extra - 1):
            expanded.append([vowel])
        expanded.append([vowel] + coda)

    return result[:best_idx] + expanded + result[best_idx + 1 :]


def _merge_to_target(syllables: List[List[str]], target_count: int) -> List[List[str]]:
    """
    Reduce syllable list to `target_count` (< len(syllables)) by merging
    adjacent unstressed syllables cleanly without dropping phonemes.
    """
    result = [list(s) for s in syllables]
    while len(result) > target_count and len(result) > 1:
        best_i = 0
        best_key: Optional[Tuple[int, int, int, int]] = None
        for i in range(len(result) - 1):
            left = result[i]
            right = result[i + 1]
            s_left = syllable_stress(left)
            s_right = syllable_stress(right)

            # 0 = both unstressed, 1 = one unstressed, 2 = both stressed
            both_stressed_penalty = (1 if s_left > 0 else 0) + (1 if s_right > 0 else 0)
            stress_sum = s_left + s_right
            # Prefer merging reduced vowels (ER0, AH0, IH0) and shorter combined clusters
            has_reduced = any(p in ("ER0", "AH0", "IH0") for p in left + right)
            reduced_rank = 0 if has_reduced else 1
            combined_len = len(left) + len(right)

            key = (both_stressed_penalty, stress_sum, reduced_rank, combined_len)
            if best_key is None or key < best_key:
                best_key = key
                best_i = i

        merged = result[best_i] + result[best_i + 1]
        result = result[:best_i] + [merged] + result[best_i + 2 :]

    return result


def _normalize_word(word: str) -> str:
    """Normalize curly apostrophes, punctuation, and casing for dictionary/G2P lookup."""
    text = (word or "").replace("\u2018", "'").replace("\u2019", "'")
    text = _CLEAN_WORD_RE.sub(" ", text).strip().lower()
    # Strip leading/trailing apostrophes and hyphens
    text = re.sub(r"^['\-]+|['\-]+$", "", text)
    text = re.sub(r"\s+", " ", text)
    return text


def _fallback_word_to_phonemes(word: str) -> List[str]:
    """
    Deterministic orthographic fallback when g2p_en is unavailable and a word
    is not in BUILTIN_WORD_DICT. Produces valid ARPAbet tokens.
    """
    clean = re.sub(r"[^a-z]", "", word.lower())
    if not clean:
        return ["AH1"]

    # Drop trailing silent 'e' for words longer than 3 letters (unless consonant + 'le')
    if len(clean) > 3 and clean.endswith("e") and not (
        clean.endswith("le") and clean[-3] not in "aeiouy"
    ):
        clean = clean[:-1]

    phones: List[str] = []
    i = 0
    while i < len(clean):
        if i + 1 < len(clean):
            pair = clean[i : i + 2]
            if pair in _FALLBACK_DIGRAPHS:
                phones.extend(_FALLBACK_DIGRAPHS[pair])
                i += 2
                continue
        ch = clean[i]
        if ch in _FALLBACK_LETTERS:
            phones.extend(_FALLBACK_LETTERS[ch])
        i += 1

    # Ensure at most one primary stress (demote subsequent *1 vowels to *0)
    seen_primary = False
    normalized: List[str] = []
    for p in phones:
        if len(p) >= 2 and p[-1] == "1":
            if seen_primary:
                normalized.append(p[:-1] + "0")
            else:
                seen_primary = True
                normalized.append(p)
        else:
            normalized.append(p)

    return normalized or ["AH1"]


def load_en_phones_from_phoneset(phoneset_path: Path | str) -> Set[str]:
    """Load all valid `en_*` phoneme tokens from a SoulX-Singer phone_set.json file."""
    with Path(phoneset_path).open("r", encoding="utf-8") as f:
        phoneset = json.load(f)
    return {p for p in phoneset if isinstance(p, str) and p.startswith("en_")}


class WordG2PAligner:
    """
    Word-level English G2P and syllable-to-phoneme aligner for SoulX-Singer.

    Lazy-loads `g2p_en.G2p` on first out-of-dictionary lookup and falls back
    cleanly if `g2p_en` is unavailable.
    """

    def __init__(
        self,
        valid_phones: Optional[Iterable[str]] = None,
        phoneset_path: Optional[Path | str] = None,
        g2p: Optional[Callable[[str], Sequence[str]]] = None,
        use_g2p: bool = True,
        extra_dict: Optional[Dict[str, Sequence[str]]] = None,
    ) -> None:
        if valid_phones is not None:
            self.valid_phones: Set[str] = {
                p if p.startswith("en_") else f"en_{p}" for p in valid_phones
            }
        elif phoneset_path is not None and Path(phoneset_path).is_file():
            self.valid_phones = load_en_phones_from_phoneset(phoneset_path)
        else:
            self.valid_phones = set(SOULX_EN_PHONES)

        self.word_dict: Dict[str, Tuple[str, ...]] = dict(BUILTIN_WORD_DICT)
        if extra_dict:
            for k, v in extra_dict.items():
                norm_k = _normalize_word(k)
                if norm_k:
                    self.word_dict[norm_k] = tuple(str(p).strip().upper() for p in v)

        self._use_g2p = use_g2p
        self._g2p: Optional[Callable[[str], Sequence[str]]] = g2p
        self._g2p_loaded: bool = g2p is not None
        self._word_cache: Dict[str, List[str]] = {}

    def _get_g2p(self) -> Optional[Callable[[str], Sequence[str]]]:
        """Lazy-load g2p_en.G2p on first use; return None if unavailable."""
        if not self._use_g2p:
            return None
        if not self._g2p_loaded:
            self._g2p_loaded = True
            try:
                from g2p_en import G2p  # type: ignore[import-not-found]

                self._g2p = G2p()
            except Exception:
                self._g2p = None
        return self._g2p

    def _validate_token(self, token: str) -> Optional[str]:
        """
        Validate a single ARPAbet token (without `en_` prefix) against
        SoulX-Singer's English phoneset. Returns the valid token or None.
        """
        tok = token.strip().upper()
        if tok.startswith("EN_"):
            tok = tok[3:]
        if not tok or not ARPABET_TOKEN_RE.match(tok):
            return None
        if f"en_{tok}" in self.valid_phones:
            return tok
        if len(tok) >= 2 and tok[-1] in "012" and f"en_{tok[:-1]}" in self.valid_phones:
            return tok[:-1]
        if f"en_{tok}0" in self.valid_phones:
            return f"{tok}0"
        return None

    def validate_phoneme(self, phoneme_str: str) -> str:
        """
        Validate and normalize a SoulX-Singer syllable phoneme string
        (e.g. `en_HH-AE1`, `en_P-AH0-N`, or `<SP>`).
        """
        raw = (phoneme_str or "").strip()
        if raw.upper() in ("<SP>", "<AP>"):
            return "<SP>"
        if raw.lower().startswith("en_"):
            raw = raw[3:]
        valid: List[str] = []
        for part in raw.split("-"):
            checked = self._validate_token(part)
            if checked is not None:
                valid.append(checked)
        if not valid:
            return "en_AH1"
        return "en_" + "-".join(valid)

    def _format_syllable(self, phones: Sequence[str]) -> str:
        valid: List[str] = []
        for p in phones:
            checked = self._validate_token(p)
            if checked is not None:
                valid.append(checked)
        if not valid:
            return "en_AH1"
        return "en_" + "-".join(valid)

    def word_to_phonemes(self, word: str) -> List[str]:
        """
        Convert a full English word to a validated list of ARPAbet tokens
        (without `en_` prefix).
        """
        norm = _normalize_word(word)
        if not norm:
            return ["AH1"]

        cached = self._word_cache.get(norm)
        if cached is not None:
            return list(cached)

        if norm in self.word_dict:
            tokens = self._validate_phone_list(self.word_dict[norm])
            self._word_cache[norm] = tokens
            return list(tokens)

        # Handle hyphenated or multi-word inputs by concatenating component words
        if "-" in norm or " " in norm:
            parts = [p for p in re.split(r"[\-\s]+", norm) if p]
            if len(parts) > 1:
                combined: List[str] = []
                for part in parts:
                    combined.extend(self.word_to_phonemes(part))
                tokens = self._validate_phone_list(combined)
                self._word_cache[norm] = tokens
                return list(tokens)

        tokens = []
        g2p = self._get_g2p()
        if g2p is not None:
            try:
                raw_phs = g2p(norm)
                tokens = self._validate_phone_list(raw_phs)
            except Exception:
                tokens = []

        if not tokens:
            tokens = self._validate_phone_list(_fallback_word_to_phonemes(norm))

        self._word_cache[norm] = tokens
        return list(tokens)

    def _validate_phone_list(self, raw_phones: Sequence[str]) -> List[str]:
        valid: List[str] = []
        for ph in raw_phones:
            checked = self._validate_token(str(ph))
            if checked is not None:
                valid.append(checked)
        return valid if valid else ["AH1"]

    def word_to_syllable_phonemes(self, word: str, target_syllable_count: int) -> List[str]:
        """
        Convert a full English word into `target_syllable_count` SoulX-Singer
        phoneme strings (`en_<P1>-<P2>-...`).

        - Runs G2P on the full word and validates against SoulX-Singer's phoneset.
        - Splits phonemes into syllables via the English Maximal Onset Principle.
        - If `target_syllable_count` > natural syllable count: repeats the vowel
          nucleus on the extra melisma syllable(s), never repeating initial stop
          consonants.
        - If `target_syllable_count` < natural syllable count: merges adjacent
          unstressed syllables cleanly.
        """
        if target_syllable_count <= 0:
            return []

        norm = _normalize_word(word)
        if not norm:
            return ["en_AH1"] * target_syllable_count

        phones = self.word_to_phonemes(norm)
        syllables = split_phonemes_into_syllables(phones)

        if target_syllable_count > len(syllables):
            syllables = _expand_for_melisma(syllables, target_syllable_count)
        elif target_syllable_count < len(syllables):
            syllables = _merge_to_target(syllables, target_syllable_count)

        return [self._format_syllable(s) for s in syllables]

    @staticmethod
    def _is_breath_item(syl: Dict[str, Any]) -> bool:
        if syl.get("isBreath") or syl.get("is_breath"):
            return True
        text = str(syl.get("text", "")).strip().upper()
        if text in ("<SP>", "<AP>"):
            return True
        ph = str(syl.get("phoneme", "") or "").strip().upper()
        if ph in ("<SP>", "<AP>"):
            return True
        return False

    @staticmethod
    def _extract_word_key(syl: Dict[str, Any]) -> Optional[Tuple[Any, str]]:
        """
        Extract a grouping key for consecutive syllables belonging to the same word.
        Returns None when no word metadata is present.
        """
        raw_word = syl.get("word")
        if not isinstance(raw_word, str) or not raw_word.strip():
            return None
        norm_word = _normalize_word(raw_word)
        if not norm_word:
            return None

        word_id = syl.get("wordIndex")
        if word_id is None:
            word_id = syl.get("word_index")
        if word_id is None:
            word_id = syl.get("wordId")
        if word_id is None:
            word_id = syl.get("word_id")

        return (word_id, norm_word)

    @staticmethod
    def _starts_new_word_instance(syl: Dict[str, Any], current_group_len: int) -> bool:
        """
        Detect explicit syllable-index resets (e.g. syllableIndex == 0) so
        back-to-back identical words like "baby baby" split into separate groups
        even if wordIndex was omitted.
        """
        if current_group_len <= 0:
            return False
        syl_idx = syl.get("syllableIndex")
        if syl_idx is None:
            syl_idx = syl.get("syllable_index")
        if syl_idx is None:
            syl_idx = syl.get("wordSyllableIndex")
        return syl_idx == 0

    def align_syllable_sequence(self, syllables: List[Dict[str, Any]]) -> List[str]:
        """
        Align a sequence of syllable dicts into SoulX-Singer phoneme strings.

        - Breath / pause items (`isBreath`, `text == "<SP>"`, `phoneme == "<SP>"`)
          map to `"<SP>"`.
        - Explicit non-empty `phoneme` overrides are validated and preserved.
        - Consecutive syllables sharing word metadata (`word`, and optionally
          `wordIndex` / `syllableIndex`) are grouped and aligned together via
          `word_to_syllable_phonemes`.
        - Syllables without `word` metadata fall back cleanly to aligning their
          own `text` as a 1-syllable item.
        """
        if not syllables:
            return []

        output: List[str] = [""] * len(syllables)
        i = 0
        n = len(syllables)

        while i < n:
            syl = syllables[i]

            if self._is_breath_item(syl):
                output[i] = "<SP>"
                i += 1
                continue

            raw_ph = syl.get("phoneme")
            if isinstance(raw_ph, str) and raw_ph.strip():
                output[i] = self.validate_phoneme(raw_ph)
                i += 1
                continue

            word_key = self._extract_word_key(syl)
            if word_key is None:
                text = str(syl.get("text", "")).strip()
                output[i] = self.word_to_syllable_phonemes(text, 1)[0]
                i += 1
                continue

            # Collect consecutive syllables belonging to the same word group.
            group_start = i
            group_len = 1
            word_str = str(syl["word"])
            expected_count = syl.get("wordSyllableCount") or syl.get("syllableCount")

            j = i + 1
            while j < n:
                nxt = syllables[j]
                if self._is_breath_item(nxt):
                    break
                nxt_ph = nxt.get("phoneme")
                if isinstance(nxt_ph, str) and nxt_ph.strip():
                    break
                nxt_key = self._extract_word_key(nxt)
                if nxt_key != word_key:
                    break
                if self._starts_new_word_instance(nxt, group_len):
                    break
                if isinstance(expected_count, int) and expected_count > 0 and group_len >= expected_count:
                    break
                group_len += 1
                j += 1

            aligned = self.word_to_syllable_phonemes(word_str, group_len)
            for offset, ph in enumerate(aligned):
                output[group_start + offset] = ph

            i = j

        return output
