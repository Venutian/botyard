"""The voice on a Cast speaker: what is new, what is said and how, quiet hours, pacing, and that the
speaker is left alone while something of the owner's is on it. No speaker or network is used."""
import datetime
import importlib.util
import json
import os
import tempfile
import types
import unittest
import wave

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
spec = importlib.util.spec_from_file_location('speaker', os.path.join(CREW, 'speaker.py'))
sp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sp)


def at(h, m):
    return datetime.datetime(2026, 11, 30, h, m)


class QuietHours(unittest.TestCase):
    def test_a_night_span_runs_past_midnight(self):
        self.assertTrue(sp.in_quiet('23:00-08:00', at(23, 30)))
        self.assertTrue(sp.in_quiet('23:00-08:00', at(3, 0)))
        self.assertFalse(sp.in_quiet('23:00-08:00', at(8, 0)))
        self.assertFalse(sp.in_quiet('23:00-08:00', at(12, 0)))

    def test_a_day_span(self):
        self.assertTrue(sp.in_quiet('12:00-13:00', at(12, 30)))
        self.assertFalse(sp.in_quiet('12:00-13:00', at(13, 0)))

    def test_empty_or_broken_is_never_quiet(self):
        for q in ('', None, 'nights', '25-3', '08:00-08:00'):
            self.assertFalse(sp.in_quiet(q, at(3, 0)), q)


class Words(unittest.TestCase):
    def test_job_numbers_are_not_read_out(self):
        said = sp.spoken('CREW-4134 Unblock: STU-4133: STU-4133 (STU-4131): Reviewer ruled')
        self.assertNotRegex(said, r'[A-Z]+-\d+')
        self.assertIn('Reviewer ruled', said)
        self.assertNotIn('::', said)

    def test_long_titles_are_cut_to_a_sentence_you_can_hear(self):
        self.assertLessEqual(len(sp.spoken(' '.join(['word'] * 60)).split()), sp.MAX_WORDS_ITEM)

    def test_one_card_is_read_out(self):
        line = sp.line_for([{'kind': 'cards', 'text': 'BAL-1898 Game: plan its rows', 'at': 1}])
        self.assertEqual(line, 'A card needs you: Game: plan its rows.')

    def test_many_things_are_counted_with_the_first_card(self):
        items = [{'kind': 'cards', 'text': 'First one', 'at': 1}, {'kind': 'cards', 'text': 'Second', 'at': 2},
                 {'kind': 'merged', 'text': 'X merged into main', 'at': 3}]
        line = sp.line_for(items)
        self.assertIn('two new cards and one merge', line)
        self.assertIn('First card: First one', line)

    def test_nothing_says_nothing(self):
        self.assertEqual(sp.line_for([]), '')


class WhatIsNew(unittest.TestCase):
    needs = [{'key': 'approval:a', 'kind': 'approval', 'title': 'Card A'}]
    feed = [{'at': 100, 'kind': 'merged', 'text': 'A merged into main'}, {'at': 90, 'kind': 'done', 'text': 'x'}]
    say = ['cards', 'merged']

    def test_the_first_look_says_nothing_already_there(self):
        items, kept = sp.new_items(self.needs, self.feed, {}, self.say, 1000)
        self.assertEqual(items, [])
        self.assertEqual(kept['since'], 100)
        self.assertEqual(kept['seen'], {'approval:a': 1000})

    def test_a_new_card_and_a_new_merge_are_said_once(self):
        _, kept = sp.new_items(self.needs, self.feed, {}, self.say, 1000)
        needs = self.needs + [{'key': 'question:b', 'kind': 'question', 'title': 'Card B'}]
        feed = self.feed + [{'at': 200, 'kind': 'merged', 'text': 'B merged into main'}, {'at': 210, 'kind': 'done', 'text': 'y'}]
        items, kept = sp.new_items(needs, feed, kept, self.say, 2000)
        self.assertEqual([i['text'] for i in items], ['B merged into main', 'Card B'])
        again, _ = sp.new_items(needs, feed, kept, self.say, 3000)
        self.assertEqual(again, [])

    def test_read_or_archived_cards_are_not_said(self):
        _, kept = sp.new_items([], [], {}, self.say, 1000)
        needs = [{'key': 'k1', 'title': 'read', 'read': True}, {'key': 'k2', 'title': 'gone', 'archived': True}]
        items, kept = sp.new_items(needs, [], kept, self.say, 2000)
        self.assertEqual(items, [])
        self.assertEqual(kept['open'], [])

    def test_kinds_not_asked_for_are_not_said(self):
        _, kept = sp.new_items([], self.feed, {}, ['merged'], 1000)
        items, _ = sp.new_items([{'key': 'n', 'title': 'new card'}], self.feed + [{'at': 300, 'kind': 'done', 'text': 'z'}], kept, ['merged'], 2000)
        self.assertEqual(items, [])

    def test_only_decisions_are_said_not_blocked_jobs_failed_runs_or_reviews(self):
        _, kept = sp.new_items([], [], {}, self.say, 1000)
        needs = [{'key': 'blocked:x', 'kind': 'blocked', 'title': 'Job is blocked'},
                 {'key': 'failed:Fred run failed', 'kind': 'failed', 'title': 'Fred run failed'},
                 {'key': 'review:y', 'kind': 'review', 'title': 'Look at it'},
                 {'key': 'approval:z', 'kind': 'approval', 'title': 'Merge it?'}]
        items, _ = sp.new_items(needs, [], kept, self.say, 2000)
        self.assertEqual([i['text'] for i in items], ['Merge it?'])

    def test_a_card_that_drops_off_and_comes_back_is_not_said_again(self):
        _, kept = sp.new_items([], [], {}, self.say, 1000)
        card = [{'key': 'question:q', 'kind': 'question', 'title': 'Which one?'}]
        first, kept = sp.new_items(card, [], kept, self.say, 2000)
        gone, kept = sp.new_items([], [], kept, self.say, 3000)
        back, kept = sp.new_items(card, [], kept, self.say, 4000)
        self.assertEqual((len(first), gone, back), (1, [], []))

    def test_cards_are_forgotten_after_two_weeks(self):
        state = {'since': 1, 'seen': {'question:q': 0}}
        items, _ = sp.new_items([{'key': 'question:q', 'kind': 'question', 'title': 'Again'}], [], state, self.say, sp.SEEN_FOR_MS + 1)
        self.assertEqual(len(items), 1)

    def test_an_older_state_with_a_plain_list_still_counts_as_met(self):
        items, kept = sp.new_items(self.needs, [], {'since': 1, 'seen': ['approval:a']}, self.say, 5000)
        self.assertEqual(items, [])
        self.assertIn('approval:a', kept['seen'])

    def test_a_held_card_answered_meanwhile_is_dropped(self):
        held = [{'kind': 'cards', 'key': 'a', 'text': 'A'}, {'kind': 'cards', 'key': 'b', 'text': 'B'}, {'kind': 'merged', 'text': 'M'}]
        self.assertEqual([i['text'] for i in sp.still_open(held, ['b'], ['a'])], ['B', 'M'])

    def test_a_held_card_survives_a_short_list_from_a_busy_botyard(self):
        # Held at night; Botyard answers with an empty list for a while (it was timing out); the card comes back.
        held = [{'kind': 'cards', 'key': 'q', 'text': 'Q'}]
        held = sp.still_open(held, [], [], now_ms=1000)
        held = sp.still_open(held, [], [], now_ms=1000 + 20 * 60 * 1000)
        self.assertEqual([i['text'] for i in held], ['Q'])
        held = sp.still_open(held, ['q'], [], now_ms=1000 + 25 * 60 * 1000)
        self.assertNotIn('missing_since', held[0])

    def test_a_held_card_gone_for_half_an_hour_is_dropped(self):
        held = sp.still_open([{'kind': 'cards', 'key': 'q', 'text': 'Q'}], [], [], now_ms=0)
        self.assertEqual(sp.still_open(held, [], [], now_ms=sp.GONE_FOR_MS), [])


class Pacing(unittest.TestCase):
    def test_at_most_so_many_an_hour(self):
        pace = sp.Pace(2)
        self.assertTrue(pace.may(0))
        pace.mark(0)
        pace.mark(10)
        self.assertFalse(pace.may(20))
        self.assertTrue(pace.may(3601))


class Settings(unittest.TestCase):
    def test_missing_file_is_the_defaults_and_bad_values_are_mended(self):
        with tempfile.TemporaryDirectory() as home:
            env = {'BOTYARD_HOME': home, 'HOME': home}
            self.assertEqual(sp.settings(env)['quiet'], '23:00-08:00')
            path = sp.places(env)['settings']
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, 'w') as f:
                json.dump({'speaker': 'Kitchen', 'volume': 7, 'say': ['cards', 'nonsense'], 'per_hour': 'x', 'other': 1}, f)
            conf = sp.settings(env)
            self.assertEqual(conf['speaker'], 'Kitchen')
            self.assertEqual(conf['volume'], 1.0)
            self.assertEqual(conf['say'], ['cards'])
            self.assertEqual(conf['per_hour'], sp.DEFAULTS['per_hour'])
            self.assertNotIn('other', conf)


class Sound(unittest.TestCase):
    def test_silence_is_added_at_both_ends(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'a.wav')
            with wave.open(path, 'wb') as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(22050)
                w.writeframes(b'\x01\x00' * 22050)
            sp.with_silence(path)
            with wave.open(path, 'rb') as w:
                self.assertEqual(w.getnframes(), 22050 + int(22050 * sp.LEAD_SILENCE_S) + int(22050 * sp.TAIL_SILENCE_S))


class Mp3(unittest.TestCase):
    """A first-generation Google Home Mini reboots on a WAV: what is sent is an MP3."""

    def test_the_sound_sent_is_an_mp3(self):
        try:
            import lameenc  # noqa: F401 - only in the speaker's private Python
        except ImportError:
            self.skipTest('lameenc is in the speaker\'s private Python only')
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'a.wav')
            with wave.open(path, 'wb') as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(22050)
                w.writeframes(b'\x00\x10' * 22050)
            out = sp.to_mp3(path)
            self.assertTrue(out.endswith('.mp3'))
            head = open(out, 'rb').read(3)
            self.assertTrue(head == b'ID3' or head[0] == 0xFF, head)

    def test_the_file_is_served_with_its_own_type(self):
        self.assertEqual(sp.AUDIO_TYPES['.mp3'], 'audio/mpeg')


class TheOwnersMusicComesFirst(unittest.TestCase):
    def cast(self, app_id):
        return types.SimpleNamespace(status=types.SimpleNamespace(app_id=app_id))

    def test_music_cast_from_an_app_means_busy(self):
        self.assertTrue(sp.busy(self.cast('2DB7CC49')))   # YouTube Music
        self.assertTrue(sp.busy(self.cast('CC32E753')))   # Spotify

    def test_idle_or_the_idle_screen_is_free(self):
        self.assertFalse(sp.busy(self.cast(None)))
        self.assertFalse(sp.busy(self.cast('E8C28D3C')))

    def player(self, title, state):
        return types.SimpleNamespace(status=types.SimpleNamespace(app_id='CC1AD845'),
                                     media_controller=types.SimpleNamespace(status=types.SimpleNamespace(title=title, player_state=state)))

    def test_the_plain_player_is_busy_only_with_someone_elses_sound(self):
        self.assertTrue(sp.busy(self.player('A podcast', 'PLAYING')))
        self.assertTrue(sp.busy(self.player('A podcast', 'PAUSED')))
        self.assertFalse(sp.busy(self.player('Botyard', 'PLAYING')))  # our own, left from a stopped run
        self.assertFalse(sp.busy(self.player('', 'IDLE')))

    def test_a_busy_speaker_is_not_spoken_over(self):
        conf = dict(sp.DEFAULTS, speaker='Kitchen')
        played = []
        disconnected = []
        fake = types.SimpleNamespace(status=types.SimpleNamespace(app_id='2DB7CC49'),
                                     disconnect=lambda timeout=0: disconnected.append(1))
        real_connect, real_play = sp.connect, sp.play
        sp.connect = lambda target: fake
        sp.play = lambda *a, **k: played.append(a)
        try:
            self.assertEqual(sp.say_now('hello', conf), 'busy')
        finally:
            sp.connect, sp.play = real_connect, real_play
        self.assertEqual(played, [])
        self.assertEqual(disconnected, [1])


if __name__ == '__main__':
    unittest.main()
