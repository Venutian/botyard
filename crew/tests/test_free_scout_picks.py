"""Which listed models the free scout counts as free and worth its coding test. A signed-in free provider
whose big coding models are never tested is free capacity the crew never gets."""
import importlib.util
import os
import sys
import unittest

CREW = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, CREW)
spec = importlib.util.spec_from_file_location('free_scout_picks', os.path.join(CREW, 'free-scout.py'))
scout = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scout)


class Picks(unittest.TestCase):
    def test_groq_is_not_tested_its_minute_is_smaller_than_an_agents_instructions(self):
        for model in ('groq/openai/gpt-oss-120b', 'groq/qwen/qwen3.8-27b', 'groq/openai/gpt-oss-20b', 'groq/whisper-large-v3'):
            self.assertFalse(scout.is_free(model), model)

    def test_cloudflare_newer_coding_models_are_tested(self):
        for model in ('cloudflare-workers-ai/@cf/qwen/qwen3.8-27b', 'cloudflare-workers-ai/@cf/zai-org/glm-4.7-flash',
                      'cloudflare-workers-ai/@cf/openai/gpt-oss-120b'):
            self.assertTrue(scout.is_free(model), model)

    def test_cloudflare_small_and_paid_plan_models_are_not(self):
        for model in ('cloudflare-workers-ai/@cf/zai-org/glm-5.3', 'cloudflare-workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017',
                      'cloudflare-workers-ai/@cf/openai/gpt-oss-20b', 'cloudflare-workers-ai/@cf/meta/llama-guard-3-8b',
                      'cloudflare-workers-ai/@cf/ibm-granite/granite-4.0-h-micro'):
            self.assertFalse(scout.is_free(model), model)

    def test_kilo_only_its_free_models(self):
        self.assertTrue(scout.is_free('kilo/nvidia/nemotron-3-ultra-550b-a55b:free'))
        self.assertFalse(scout.is_free('kilo/anthropic/claude-sonnet-5-5'))   # sold on the same key
        self.assertFalse(scout.is_free('kilo/z-ai/glm-5.3'))
        self.assertFalse(scout.is_free('kilo/liquid/lfm-3-1.7b:free'))        # free but too small

    def test_hyperbolic_is_paid(self):
        # Its inference is paid from a deposit, so even its big coding models are not free.
        for model in ('hyperbolic/kimi-k3', 'hyperbolic/glm-5.3', 'hyperbolic/deepseek-v4.1-flash'):
            self.assertFalse(scout.is_free(model), model)

    def test_zai_only_its_flash_models(self):
        self.assertTrue(scout.is_free('zai/glm-4.7-flash'))
        self.assertTrue(scout.is_free('zai/glm-4.5-flash'))
        self.assertFalse(scout.is_free('zai/glm-4.7'))
        self.assertFalse(scout.is_free('zai/glm-4.7-flashx'))                  # the paid fast one

    def test_the_rules_come_from_the_providers_file(self):
        rules = {p['id']: p for p in scout.botyard_home.free_providers()}
        for provider in ('zai', 'kilo', 'cloudflare-workers-ai'):
            self.assertIn(provider, rules, f'{provider} is a free provider the scout tests')
        self.assertTrue(rules['kilo'].get('worth'), 'Kilo: free and worth a coding test, both')

    def test_paid_lists_stay_out(self):
        self.assertFalse(scout.is_free('openrouter/z-ai/glm-5.3'))       # no :free mark
        self.assertFalse(scout.is_free('zai/glm-5.3'))                   # Z.ai bills its non-Flash models
        self.assertFalse(scout.is_free('opencode/glm-5.3'))              # Zen's paid one


if __name__ == '__main__':
    unittest.main()


class RouterProviders(unittest.TestCase):
    """Requesty and Runcrate sell many models on the same key; only their free-plan ones are tested (6 Dec 2026)."""
    def test_requesty_only_its_free_plan_models(self):
        for model in ('requesty/nvidia/nemotron-3-ultra-550b-a55b', 'requesty/gemma-4-31b-it', 'requesty/poolside/laguna-m.1'):
            self.assertTrue(scout.is_free(model), model)
        for model in ('requesty/claude-fable-5.2', 'requesty/openai/gpt-6', 'requesty/deepseek-v4.1-flash'):
            self.assertFalse(scout.is_free(model), model)

    def test_runcrate_only_its_weekly_five(self):
        for model in ('runcrate/deepseek-ai/DeepSeek-V4.1-Flash', 'runcrate/zai-org/GLM-5.3', 'runcrate/openai/gpt-oss-120b'):
            self.assertTrue(scout.is_free(model), model)
        for model in ('runcrate/moonshotai/Kimi-K2.6', 'runcrate/deepseek-ai/DeepSeek-V4.1-Flash-1017', 'runcrate/deepseek-ai/DeepSeek-V3.2'):
            self.assertFalse(scout.is_free(model), model)


class Order(unittest.TestCase):
    def test_quiet_models_wait_behind_ones_never_tested(self):
        import tempfile
        log = os.path.join(tempfile.mkdtemp(), 'free-scout.log')
        with open(log, 'w') as f:
            f.write('2026-12-05 04:32 cohere/command-a-vision-07-2025: does not answer now, tried again next run\n'
                    '2026-12-05 04:32 opencode/subq-savant-1.4-free: 25/25 in 122s, strong\n')
        self.assertEqual(scout.quiet_before(log), {'cohere/command-a-vision-07-2025'})
        self.assertEqual(scout.quiet_before(log + '.missing'), set())


class Answers(unittest.TestCase):
    def test_a_model_the_plan_does_not_include_is_paid_not_quiet(self):
        self.assertTrue(scout.PAID.search('Error: This model is not available in your subscription tier'))
        self.assertFalse(scout.PAID.search('Error: Unexpected server error. Check server logs for details.'))

    def test_the_test_runs_with_the_providers_settings(self):
        import botyard_home
        extra = botyard_home.providers_config()
        if extra:
            self.assertEqual(scout.at('/tmp')['OPENCODE_CONFIG'], extra)


class GoogleKey(unittest.TestCase):
    def test_googles_key_reaches_opencode_under_its_own_name_too(self):
        import tempfile
        import botyard_home
        home = tempfile.mkdtemp()
        os.makedirs(os.path.join(home, 'keys'))
        with open(os.path.join(home, 'keys', 'google.key'), 'w') as f:
            f.write('k1\n')
        env = {'BOTYARD_HOME': home}
        got = botyard_home.key_env(env)
        if botyard_home.places(env)['keys'] == os.path.join(home, 'keys'):
            self.assertEqual(got.get('GEMINI_API_KEY'), 'k1')
            self.assertEqual(got.get('GOOGLE_GENERATIVE_AI_API_KEY'), 'k1')
