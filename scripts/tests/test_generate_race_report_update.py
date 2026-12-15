import base64
import importlib.util
import io
import urllib.error
from pathlib import Path
import tempfile
import unittest
from unittest import mock


ROOT = Path(__file__).resolve().parents[2]
MODULE_PATH = ROOT / "scripts" / "generate_race_report_update.py"
SPEC = importlib.util.spec_from_file_location("generate_race_report_update", MODULE_PATH)
assert SPEC and SPEC.loader
GENERATOR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(GENERATOR)


class OpenAIModelFallbackTests(unittest.TestCase):
    def test_missing_model_retries_same_request_on_fallback(self):
        error = urllib.error.HTTPError(
            "https://api.openai.com/v1/responses", 404, "Not Found", {},
            io.BytesIO(b'{"error":{"code":"model_not_found"}}'),
        )
        request = {"model": "retired-model", "input": "recap"}
        with mock.patch.dict(GENERATOR.os.environ, {
            "OPENAI_API_KEY": "test-key", "OPENAI_FALLBACK_MODEL": "backup-model",
        }), mock.patch.object(GENERATOR, "request_openai", side_effect=[error, {"files": []}]) as send:
            self.assertEqual(GENERATOR.post_openai(request), {"files": []})

        self.assertEqual(send.call_args_list, [
            mock.call({"model": "retired-model", "input": "recap"}, "test-key"),
            mock.call({"model": "backup-model", "input": "recap"}, "test-key"),
        ])
        self.assertEqual(request["model"], "retired-model")

    def test_unrelated_404_does_not_retry(self):
        error = urllib.error.HTTPError(
            "https://api.openai.com/v1/responses", 404, "Not Found", {},
            io.BytesIO(b'{"error":{"code":"not_found"}}'),
        )
        with mock.patch.dict(GENERATOR.os.environ, {
            "OPENAI_API_KEY": "test-key",
        }), mock.patch.object(GENERATOR, "request_openai", side_effect=error) as send:
            with self.assertRaisesRegex(RuntimeError, "OpenAI API request failed: 404"):
                GENERATOR.post_openai({"model": "primary-model"})

        send.assert_called_once()


class VerbatimRecapTests(unittest.TestCase):
    def test_verbatim_mode_preserves_summary_and_body_but_keeps_structured_front_matter(self):
        body = "Karley Piers won the Breakaway 5k in 17:29!"
        files = [
            {
                "path": "_posts/2026-08-15-karley-piers-breakaway-5k.md",
                "content": (
                    "---\n"
                    "title: Karley Piers wins the Breakaway 5K.\n"
                    "date: 2026-08-15\n"
                    "category: Results\n"
                    "layout_style: single\n"
                    "summary: Karley Piers won in Old Orchard Beach.\n"
                    "tags:\n"
                    "  - Karley Piers\n"
                    "  - Breakaway 5K\n"
                    "---\n\n"
                    "Smoothed replacement copy.\n"
                ),
            }
        ]

        GENERATOR.enforce_discord_verbatim_copy(
            files,
            {"source": "discord", "editorial_mode": "verbatim", "text": body},
        )

        self.assertTrue(files[0]["content"].endswith(f"---\n\n{body}\n"))
        self.assertIn(f"summary: {GENERATOR.yaml_double_quoted(body)}", files[0]["content"])
        self.assertNotIn("summary: Karley Piers won in Old Orchard Beach.", files[0]["content"])
        self.assertIn("tags:\n  - Karley Piers\n  - Breakaway 5K", files[0]["content"])

    def test_verbatim_mode_removes_malformed_summary_continuation_lines(self):
        body = (
            "The Weekly Back Cove Series ended on Wednesday.\n\n"
            "Nick Denari took the overall men's win.\n\n"
            "Enzo Giampaolo won the summer's final race."
        )
        files = [
            {
                "path": "_posts/2026-08-26-weekly-back-cove-season-finale.md",
                "content": (
                    "---\n"
                    'title: "Weekly Back Cove Series season finale"\n'
                    "date: 2026-08-26\n"
                    'summary: "The Weekly Back Cove Series ended on Wednesday.\\n\\nNick Denari took the overall men\'s win."\n'
                    "\n"
                    "Nick Denari took the overall men's win.\n"
                    "\n"
                    "Enzo Giampaolo won the summer's final race.\"\n"
                    "tags:\n"
                    '  - "Nick Denari"\n'
                    '  - "Enzo Giampaolo"\n'
                    "---\n\n"
                    "Smoothed replacement copy.\n"
                ),
            }
        ]

        GENERATOR.enforce_discord_verbatim_copy(
            files,
            {"source": "discord", "editorial_mode": "verbatim", "text": body},
        )

        content = files[0]["content"]
        self.assertIn(f"summary: {GENERATOR.yaml_double_quoted(body)}", content)
        self.assertIn('tags:\n  - "Nick Denari"\n  - "Enzo Giampaolo"', content)
        self.assertNotIn("\nNick Denari took the overall men's win.\n", content.split("---", 2)[1])
        self.assertTrue(content.endswith(f"---\n\n{body}\n"))

    def test_generated_posts_require_tags(self):
        files = [
            {
                "path": "_posts/2026-08-15-untagged.md",
                "content": "---\ntitle: Untagged.\n---\n",
            }
        ]

        with self.assertRaisesRegex(ValueError, "must include at least one tag"):
            GENERATOR.validate_post_tags(files)

    def test_tag_pages_are_added_for_new_post_tags(self):
        files = [
            {
                "path": "_posts/2026-08-15-example.md",
                "content": "---\ntags:\n  - New Regression Race\n---\n",
            }
        ]

        additions = GENERATOR.ensure_tag_pages(files)

        self.assertEqual(additions[0]["path"], "updates/tags/new-regression-race/index.html")
        self.assertIn('tag: "New Regression Race"', additions[0]["content"])

    def test_discord_attachment_is_kept_when_model_omits_it_in_verbatim_mode(self):
        body = "Karley Piers won the Breakaway 5k in 17:29!"
        tiny_png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        )
        email = {
            "source": "discord",
            "editorial_mode": "verbatim",
            "text": body,
            "attachments": [
                {
                    "filename": "karley-finish.png",
                    "content_type": "image/png",
                    "data": base64.b64encode(tiny_png).decode("ascii"),
                }
            ],
        }
        files = [
            {
                "path": "_posts/2026-08-15-karley-piers-breakaway-5k.md",
                "content": (
                    "---\n"
                    "title: Karley Piers wins the Breakaway 5K.\n"
                    "date: 2026-08-15\n"
                    "category: Results\n"
                    "layout_style: single\n"
                    "summary: Karley Piers won in Old Orchard Beach.\n"
                    "tags:\n"
                    "  - Karley Piers\n"
                    "  - Breakaway 5K\n"
                    "---\n\n"
                    "Smoothed replacement copy.\n"
                ),
            }
        ]
        result = {"assumptions": []}

        with tempfile.TemporaryDirectory() as directory, mock.patch.object(
            GENERATOR, "ROOT", Path(directory)
        ), mock.patch.object(
            GENERATOR,
            "GENERATED_FILES_PATH",
            Path(directory) / "tmp" / "generated-files.txt",
        ):
            staged = GENERATOR.stage_email_attachments(email, "2026-08-15")
            GENERATOR.enforce_discord_verbatim_copy(files, email)
            GENERATOR.ensure_attached_images_used(staged, files, result)
            kept = GENERATOR.prune_unused_attachments(staged, files)
            renamed = GENERATOR.rename_kept_attachments(staged, files, kept)

            self.assertEqual(len(renamed), 1)
            self.assertTrue((Path(directory) / renamed[0]).is_file())
            self.assertIn(renamed[0], files[0]["content"])
            self.assertIn("layout_style: feature\nimage:", files[0]["content"])
            self.assertTrue(files[0]["content"].endswith(f"---\n\n{body}\n"))
            self.assertIn("Included submitted image attachments", result["assumptions"][0])

            GENERATOR.write_generated_files_manifest([files[0]["path"], *renamed])
            manifest = GENERATOR.GENERATED_FILES_PATH.read_text(encoding="utf-8")
            self.assertIn(renamed[0], manifest.splitlines())


class PrBodyPreviewTests(unittest.TestCase):
    def test_write_pr_body_renders_post_like_site_preview(self):
        post_path = "_posts/2026-10-13-bethanie-brown-alexis-wilbert-boston.md"
        image_path = "assets/images/email/2026-10-13/bethanie.png"
        content = (
            "---\n"
            'title: "Bethanie Brown 34:53; Alexis Wilbert 35:37 in Boston"\n'
            "date: 2026-10-13\n"
            'category: "Results"\n'
            'layout_style: "image-row"\n'
            "images:\n"
            f'  - src: "{image_path}"\n'
            '    alt: "Dirigo race photo."\n'
            'summary: "Dirigo Elite women raced in Boston."\n'
            "tags:\n"
            '  - "Boston"\n'
            "links:\n"
            '  - label: "Results"\n'
            '    url: "https://example.com/results"\n'
            "---\n\n"
            "Dirigo Elite women raced in Boston.\n"
        )

        with tempfile.TemporaryDirectory() as directory, mock.patch.object(
            GENERATOR, "ROOT", Path(directory)
        ), mock.patch.object(
            GENERATOR,
            "PR_BODY_PATH",
            Path(directory) / "tmp" / "race-report-pr-body.md",
        ), mock.patch.dict(
            "os.environ",
            {
                "GITHUB_REPOSITORY": "crowjonah/dirigorc",
                "PR_BRANCH": "automation/race-report-123",
            },
            clear=False,
        ):
            target = Path(directory) / post_path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

            GENERATOR.write_pr_body(
                {
                    "summary": "Generated a Boston results update.",
                    "assumptions": ["Used submitted Discord photos."],
                    "missing": [],
                    "skipped_duplicates": [],
                },
                [post_path, image_path],
                {
                    "source": "discord",
                    "command": "recap",
                    "submitted_by": "Jonah",
                    "editorial_mode": "verbatim",
                },
                [{"path": image_path}],
                [image_path],
                "race-report",
            )

            body = GENERATOR.PR_BODY_PATH.read_text(encoding="utf-8")

        self.assertIn("## Site preview", body)
        self.assertIn("_Results_", body)
        self.assertIn("# Bethanie Brown 34:53; Alexis Wilbert 35:37 in Boston", body)
        self.assertIn("Dirigo Elite women raced in Boston.", body)
        self.assertIn("Results · Oct 13, 2026", body)
        self.assertIn(
            f"![Dirigo race photo.](https://raw.githubusercontent.com/crowjonah/dirigorc/automation/race-report-123/{image_path})",
            body,
        )
        self.assertIn("[Results](https://example.com/results)", body)
        self.assertIn("<details>", body)
        self.assertIn("<summary>Automation notes</summary>", body)
        self.assertIn("Source: **Discord /recap** submitted by `Jonah` (verbatim mode)", body)
        self.assertIn(f"- `{post_path}`", body)
        self.assertIn("### Generator summary", body)
        self.assertIn("Generated a Boston results update.", body)
        # Identical body/summary should not be duplicated in the preview.
        self.assertEqual(body.count("Dirigo Elite women raced in Boston."), 1)

    def test_write_pr_body_renders_calendar_event_preview(self):
        event_path = "_events/2026-10-04-maine-marathon.md"
        content = (
            "---\n"
            "title: Maine Marathon, Half Marathon, and Relay\n"
            "date: 2026-10-04\n"
            "time: 7:45 AM\n"
            "type: Race\n"
            "location: Portland, ME\n"
            "summary: Maine Track Club's fall marathon weekend.\n"
            "team_note: Spot Dirigo blue over longer distances.\n"
            "event_url: https://mainemarathon.com/\n"
            "registration_url: https://runsignup.com/Race/ME/Portland/MaineMarathon\n"
            "---\n"
        )

        with tempfile.TemporaryDirectory() as directory, mock.patch.object(
            GENERATOR, "ROOT", Path(directory)
        ), mock.patch.object(
            GENERATOR,
            "PR_BODY_PATH",
            Path(directory) / "tmp" / "race-report-pr-body.md",
        ):
            target = Path(directory) / event_path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

            GENERATOR.write_pr_body(
                {"summary": "Added Maine Marathon to the calendar."},
                [event_path],
                {
                    "source": "discord",
                    "command": "event",
                    "submitted_by": "Jonah",
                    "editorial_mode": "agentic",
                    "subject": "Maine Marathon",
                    "from": "Jonah",
                },
                [],
                [],
                "calendar-event",
            )

            body = GENERATOR.PR_BODY_PATH.read_text(encoding="utf-8")

        self.assertIn("_Race_", body)
        self.assertIn("# Maine Marathon, Half Marathon, and Relay", body)
        self.assertIn("Maine Track Club's fall marathon weekend.", body)
        self.assertIn("- **Date:** Oct 4, 2026", body)
        self.assertIn("- **Time:** 7:45 AM", body)
        self.assertIn("- **Location:** Portland, ME", body)
        self.assertIn("> Spot Dirigo blue over longer distances.", body)
        self.assertIn("[Event details](https://mainemarathon.com/)", body)
        self.assertIn("[Register](https://runsignup.com/Race/ME/Portland/MaineMarathon)", body)


class CorrectionEditTests(unittest.TestCase):
    def test_edit_existing_refuses_a_changed_date_line(self):
        source = "---\ndate: 2026-01-02\n---\n\nHi\n"
        changed = "---\ndate: 2026-01-03\n---\n\nHi\n"
        with mock.patch.object(GENERATOR, "call_openai", return_value=self.model(changed)):
            with self.assertRaisesRegex(ValueError, "date:"):
                GENERATOR.edit_existing(self.wire(), {"_posts/2026-01-02-a.md": source})

    def test_edit_existing_refuses_a_broken_front_matter_fence(self):
        source = "---\ndate: 2026-01-02\n---\n\nHi\n"
        broken = "---\ndate: 2026-01-02\n---\n\n---\nHi\n"
        with mock.patch.object(GENERATOR, "call_openai", return_value=self.model(broken)):
            with self.assertRaisesRegex(ValueError, "front-matter"):
                GENERATOR.edit_existing(self.wire(), {"_posts/2026-01-02-a.md": source})

    def test_edit_existing_refuses_a_new_file(self):
        source = "---\ndate: 2026-01-02\n---\n\nHi\n"
        with mock.patch.object(GENERATOR, "call_openai", return_value={
            "files": [{"path": "_posts/2026-01-02-new.md", "content": source}],
            "summary": "",
            "assumptions": [],
            "skipped_duplicates": [],
            "missing": [],
        }):
            with self.assertRaisesRegex(ValueError, "not an existing file"):
                GENERATOR.edit_existing(self.wire(), {"_posts/2026-01-02-a.md": source})

    def test_edit_existing_returns_the_existing_file(self):
        source = "---\ndate: 2026-01-02\n---\n\nHi\n"
        updated = "---\ndate: 2026-01-02\n---\n\nHello\n"
        with mock.patch.object(GENERATOR, "call_openai", return_value=self.model(updated)) as call:
            files = GENERATOR.edit_existing(self.wire(), {"_posts/2026-01-02-a.md": source})
        self.assertEqual(files, [{"path": "_posts/2026-01-02-a.md", "content": updated}])
        self.assertNotIn("skip_dates", call.call_args.args[0])

    def test_edit_existing_lists_submitted_photos_in_the_prompt(self):
        path = "_posts/2026-11-01-bethanie-brown-cambridge-half-pr.md"
        source = "---\ndate: 2026-11-01\nlayout_style: single\n---\n\nBethanie Brown\n"
        updated = "---\ndate: 2026-11-01\nlayout_style: single\n---\n\nBethanie Brown\n"
        staged = [{
            "path": "assets/images/email/2026-11-01/bethanie-finish.jpg",
            "filename": "bethanie-finish.jpg",
            "content_type": "image/jpeg",
            "size": "12",
            "alt": "Dirigo race photo.",
        }]
        with mock.patch.object(GENERATOR, "call_openai", return_value={
            "files": [{"path": path, "content": updated}],
            "summary": "",
            "assumptions": [],
            "skipped_duplicates": [],
            "missing": [],
        }) as call:
            GENERATOR.edit_existing(self.wire(), {path: source}, staged_attachments=staged)
        prompt = call.call_args.args[0]
        self.assertIn("assets/images/email/2026-11-01/bethanie-finish.jpg", prompt)
        self.assertIn("Submitted image attachments are listed below", prompt)

    def test_correction_adds_a_forgotten_photo_to_the_existing_post(self):
        path = "_posts/2026-11-01-bethanie-brown-cambridge-half-pr.md"
        source = "---\ndate: 2026-11-01\nlayout_style: single\n---\n\nBethanie Brown\n"
        photo = {
            "path": "assets/images/email/2026-11-01/bethanie-finish.jpg",
            "filename": "bethanie-finish.jpg",
            "alt": "Dirigo race photo.",
        }
        files = [{"path": path, "content": source}]
        result = {"assumptions": [], "missing": []}
        GENERATOR.ensure_attached_images_used([photo], files, result)
        self.assertIn(photo["path"], files[0]["content"])
        self.assertIn("layout_style: feature", files[0]["content"])
        self.assertIn("image:", files[0]["content"])
        self.assertIn(f"  src: {photo['path']}", files[0]["content"])

    def test_correction_rewrites_a_bare_image_string_path(self):
        path = "_posts/2026-11-01-bethanie-brown-cambridge-half-pr.md"
        photo_path = "assets/images/email/2026-11-02/bethanie-finish.jpg"
        source = (
            "---\n"
            'title: "Bethanie Brown 1:13:59 at Cambridgeside Cambridge Half — big half PR"\n'
            "date: 2026-11-01\n"
            "layout_style: single\n"
            f'image: "{photo_path}"\n'
            "tags:\n"
            '  - "Cambridge Half Marathon"\n'
            '  - "Bethanie Brown"\n'
            "---\n\n"
            "Bethanie Brown\n"
        )
        photo = {
            "path": photo_path,
            "filename": "bethanielily13-1793573442-4021107814289544756-412070443.jpg",
            "alt": "Dirigo race photo.",
        }
        files = [{"path": path, "content": source}]
        result = {"assumptions": [], "missing": []}
        GENERATOR.ensure_attached_images_used([photo], files, result)
        content = files[0]["content"]
        self.assertIn("image:", content)
        self.assertIn(f"  src: {photo_path}", content)
        self.assertIn('  alt: "Bethanie Brown at the Cambridge Half Marathon."', content)
        self.assertNotIn(f'image: "{photo_path}"', content)
        self.assertTrue(GENERATOR.image_path_has_src(content, photo_path))
        self.assertIn("image.src", result["assumptions"][0])

    def test_calendar_correction_keeps_one_date_off_the_series_location(self):
        source = "---\ndate: 2026-07-18\n---\n\nHi\n"
        updated = "---\ndate: 2026-07-18\n---\n\nHello\n"
        path = "_events/2026-07-18-payson-park-long-run.md"
        wire = self.wire()
        wire["mode"] = "calendar-event"
        wire["path"] = path
        with mock.patch.object(GENERATOR, "call_openai", return_value={
            "files": [{"path": path, "content": updated}],
            "summary": "",
            "assumptions": [],
            "skipped_duplicates": [],
            "missing": [],
        }) as call:
            files = GENERATOR.edit_existing(wire, {path: source})
        self.assertEqual(files, [{"path": path, "content": updated}])
        self.assertIn("skip_dates", call.call_args.args[0])
        self.assertIn("new event", call.call_args.args[0])
        self.assertIn("team_note", call.call_args.args[0])

    def test_calendar_correction_adds_the_one_off_event(self):
        series = "_events/2026-07-18-payson-park-long-run.md"
        one_off = "_events/2026-10-31-leon-gorman-park-long-run.md"
        source = "---\ndate: 2026-07-18\nlocation: Payson Park\n---\n"
        kept = "---\ndate: 2026-07-18\nlocation: Payson Park\nskip_dates:\n  - 2026-10-31\n---\n"
        created = "---\ndate: 2026-10-31\nlocation: Leon Gorman Park, Freeport, ME\n---\n"
        wire = self.wire()
        wire["mode"] = "calendar-event"
        wire["path"] = series
        with mock.patch.object(GENERATOR, "call_openai", return_value={
            "files": [
                {"path": series, "content": kept},
                {"path": one_off, "content": created},
            ],
            "summary": "",
            "assumptions": [],
            "skipped_duplicates": [],
            "missing": [],
        }):
            files = GENERATOR.edit_existing(wire, {series: source})
        self.assertEqual(files, [
            {"path": series, "content": GENERATOR.normalize_front_matter(kept)},
            {"path": one_off, "content": GENERATOR.normalize_front_matter(created)},
        ])

    def test_calendar_correction_refuses_a_one_off_on_the_wrong_date(self):
        series = "_events/2026-07-18-payson-park-long-run.md"
        one_off = "_events/2026-10-31-leon-gorman-park-long-run.md"
        source = "---\ndate: 2026-07-18\n---\n"
        kept = "---\ndate: 2026-07-18\n---\n"
        created = "---\ndate: 2026-11-07\n---\n"
        wire = self.wire()
        wire["mode"] = "calendar-event"
        wire["path"] = series
        with mock.patch.object(GENERATOR, "call_openai", return_value={
            "files": [
                {"path": series, "content": kept},
                {"path": one_off, "content": created},
            ],
            "summary": "",
            "assumptions": [],
            "skipped_duplicates": [],
            "missing": [],
        }):
            with self.assertRaisesRegex(ValueError, "date: line must be 2026-10-31"):
                GENERATOR.edit_existing(wire, {series: source})

    def test_edit_existing_quotes_a_note_that_contains_a_colon(self):
        source = "---\ndate: 2026-07-18\nteam_note: Meet at Payson.\n---\n"
        note = (
            "Dave Ouellette leads the weekly run. Note: On 2026-10-31 we will be running in Freeport "
            "— meet at Leon Gorman Park at 8:00 AM."
        )
        updated = f"---\ndate: 2026-07-18\nteam_note: {note}\n---\n"
        path = "_events/2026-07-18-payson-park-long-run.md"
        with mock.patch.object(GENERATOR, "call_openai", return_value={
            "files": [{"path": path, "content": updated}],
            "summary": "",
            "assumptions": [],
            "skipped_duplicates": [],
            "missing": [],
        }):
            files = GENERATOR.edit_existing(self.wire(), {path: source})
        content = files[0]["content"]
        self.assertIn(f"team_note: {GENERATOR.yaml_double_quoted(note)}", content)
        self.assertIn("date: 2026-07-18", content)

    def test_write_pr_body_appends_the_correction_marker(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(
            GENERATOR, "PR_BODY_PATH", Path(directory) / "body.md"
        ):
            GENERATOR.write_pr_body(
                {"summary": "Corrected the time."},
                [],
                {"source": "discord", "command": "recap", "from": "Jonah", "subject": "Correction"},
                [],
                [],
                "race-report",
                marker="<!-- dirigo-correction: _posts/2026-01-02-a.md abc -->",
                revision="published",
            )
            body = GENERATOR.PR_BODY_PATH.read_text(encoding="utf-8")
        self.assertTrue(body.startswith("<!-- dirigo-review: published-post -->\n\nThis revises a post already on the site (`_posts/2026-01-02-a.md`).\n\n**Change:** Corrected the time.\n"))
        self.assertTrue(body.rstrip().endswith("<!-- dirigo-correction: _posts/2026-01-02-a.md abc -->"))

    def test_write_pr_body_marks_a_published_calendar_revision(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(
            GENERATOR, "PR_BODY_PATH", Path(directory) / "body.md"
        ):
            GENERATOR.write_pr_body(
                {"summary": "Meet at Freeport."},
                [],
                {"source": "discord", "command": "event", "from": "Jonah", "subject": "Correction"},
                [],
                [],
                "calendar-event",
                marker="<!-- dirigo-correction: _events/2026-10-31-payson.md abc -->",
                revision="published",
            )
            body = GENERATOR.PR_BODY_PATH.read_text(encoding="utf-8")
        self.assertIn("<!-- dirigo-review: published-event -->", body)
        self.assertIn("This revises a calendar event already on the site (`_events/2026-10-31-payson.md`).", body)

    def wire(self):
        return {
            "instruction": "Say hello.",
            "path": "_posts/2026-01-02-a.md",
            "readFrom": "main",
            "mode": "race-report",
        }

    def model(self, content):
        return {
            "files": [{"path": "_posts/2026-01-02-a.md", "content": content}],
            "summary": "",
            "assumptions": [],
            "skipped_duplicates": [],
            "missing": [],
        }


class SelfReportTests(unittest.TestCase):
    def test_normalize_keeps_self_report_inference(self):
        email = GENERATOR.normalize_email_payload({
            "email": {
                "source": "discord",
                "command": "recap",
                "editorial_mode": "self-report",
                "from": "Seth (1)",
                "subject": "Discord /recap",
                "text": "18:42 at Back Cove",
                "trigger": "reaction",
                "authored_by": "Seth (1)",
                "inference": {
                    "self_report": True,
                    "runner": "Seth Crockett",
                    "notes": ["Seth Crockett is the runner because the note does not name someone else."],
                },
            }
        })
        self.assertEqual(email["editorial_mode"], "self-report")
        self.assertEqual(email["inference"]["runner"], "Seth Crockett")
        self.assertEqual(email["trigger"], "reaction")

        unknown = GENERATOR.normalize_email_payload({
            "email": {
                "source": "discord",
                "editorial_mode": "mystery",
                "from": "Seth",
                "subject": "Discord /recap",
                "text": "A long enough recap with a result in 18:42 and a date on Saturday at Back Cove.",
            }
        })
        self.assertEqual(unknown["editorial_mode"], "verbatim")

    def test_prompt_context_names_the_inferred_runner_and_assumptions_keep_the_note(self):
        email = {
            "inference": {
                "self_report": True,
                "runner": "Seth Crockett",
                "reported_on": "2026-10-26",
                "notes": ["Seth Crockett is the runner because the note does not name someone else."],
            },
            "authored_by": "Seth (1)",
        }
        context = GENERATOR.self_report_context(email)
        self.assertIn("Runner: Seth Crockett", context)
        self.assertIn("Inferred date: 2026-10-26", context)
        self.assertIn("Seth (1)", GENERATOR.message_author_context(email))

        result = {"assumptions": ["Model note."]}
        GENERATOR.merge_inference_assumptions(result, email)
        self.assertEqual(
            result["assumptions"],
            ["Seth Crockett is the runner because the note does not name someone else.", "Model note."],
        )

    def test_reaction_source_line_names_the_author(self):
        line = GENERATOR.source_line(
            {
                "source": "discord",
                "trigger": "reaction",
                "submitted_by": "Crow (2)",
                "authored_by": "Seth (1)",
                "editorial_mode": "self-report",
                "from": "Crow (2)",
                "subject": "Discord /recap",
            },
            "race-report",
        )
        self.assertIn("Discord reaction", line)
        self.assertIn("Crow (2)", line)
        self.assertIn("Seth (1)", line)


class ScreenshotReadingTests(unittest.TestCase):
    def test_results_screenshot_is_transcribed_and_removed_while_the_race_photo_stays(self):
        tiny_png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        )
        email = {
            "attachments": [
                {
                    "filename": "rich-finish.png",
                    "content_type": "image/png",
                    "data": base64.b64encode(tiny_png).decode("ascii"),
                },
                {
                    "filename": "results-card.png",
                    "content_type": "image/png",
                    "data": base64.b64encode(tiny_png).decode("ascii"),
                },
            ]
        }
        transcription = "Richard Alff\nNet Time 1:21:15.0\n11th Overall\n1st M50-54"

        with tempfile.TemporaryDirectory() as directory, mock.patch.object(GENERATOR, "ROOT", Path(directory)):
            staged = GENERATOR.stage_email_attachments(email, "2026-10-18")
            photo = next(item for item in staged if "rich-finish" in item["filename"])
            card = next(item for item in staged if "results-card" in item["filename"])
            photos, notes = GENERATOR.apply_image_readings(
                staged,
                [
                    {"path": photo["path"], "kind": "race-photo", "text": ""},
                    {"path": card["path"], "kind": "stats-screenshot", "text": transcription},
                ],
            )

            self.assertEqual([item["path"] for item in photos], [photo["path"]])
            self.assertTrue((Path(directory) / photo["path"]).is_file())
            self.assertFalse((Path(directory) / card["path"]).exists())
            self.assertIn("1:21:15.0", GENERATOR.stats_screenshot_context(notes))
            self.assertIn("not post photos", GENERATOR.stats_screenshot_context(notes))

            files = [{"path": "_posts/2026-10-18-rich-alff.md", "content": "---\ntitle: Rich Alff\n---\n\nBody.\n"}]
            result = {"assumptions": []}
            GENERATOR.ensure_attached_images_used(photos, files, result)
            self.assertIn(photo["path"], files[0]["content"])
            self.assertNotIn(card["path"], files[0]["content"])
            GENERATOR.merge_screenshot_assumptions(result, notes)
            self.assertIn("1:21:15.0", result["assumptions"][0])
            self.assertIn("left that image out", result["assumptions"][0])

    def test_blank_screenshot_reading_keeps_the_image(self):
        tiny_png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        )
        email = {
            "attachments": [
                {
                    "filename": "results-card.png",
                    "content_type": "image/png",
                    "data": base64.b64encode(tiny_png).decode("ascii"),
                }
            ]
        }
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(GENERATOR, "ROOT", Path(directory)):
            staged = GENERATOR.stage_email_attachments(email, "2026-10-18")
            photos, notes = GENERATOR.apply_image_readings(
                staged,
                [{"path": staged[0]["path"], "kind": "stats-screenshot", "text": "   "}],
            )
            self.assertEqual(photos, staged)
            self.assertEqual(notes, [])
            self.assertTrue((Path(directory) / staged[0]["path"]).is_file())

    def test_reading_request_sends_each_image_and_keeps_a_bib_photo(self):
        tiny_png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        )
        email = {
            "attachments": [
                {
                    "filename": "rich-finish.png",
                    "content_type": "image/png",
                    "data": base64.b64encode(tiny_png).decode("ascii"),
                }
            ]
        }
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(GENERATOR, "ROOT", Path(directory)):
            staged = GENERATOR.stage_email_attachments(email, "2026-10-18")
            body = GENERATOR.attachment_reading_body(staged, "gpt-5-mini")

        content = body["input"][0]["content"]
        self.assertIn("bib number", content[0]["text"])
        self.assertEqual(content[1]["text"], f"Image path: {staged[0]['path']}")
        self.assertEqual(content[2]["type"], "input_image")
        self.assertTrue(content[2]["image_url"].startswith("data:image/png;base64,"))
        self.assertEqual(body["text"]["format"]["schema"]["properties"]["images"]["items"]["properties"]["kind"]["enum"], ["race-photo", "stats-screenshot"])

    def test_failed_screenshot_reading_keeps_every_image(self):
        staged = [{"path": "assets/images/email/2026-10-18/rich-finish.png"}]
        with mock.patch.object(GENERATOR, "read_attachment_images", side_effect=RuntimeError("vision failed")):
            photos, notes = GENERATOR.separate_results_screenshots(staged, "gpt-5-mini")
        self.assertEqual(photos, staged)
        self.assertEqual(notes, [])


class AttachmentAltTests(unittest.TestCase):
    def test_id_like_filename_stays_a_plain_alt(self):
        alt = GENERATOR.deterministic_attachment_alt({
            "filename": "mainetrack-xc-1792879719-4015288571166528503-1445532972.jpg",
        })
        self.assertEqual(alt, "Dirigo race photo.")

    def test_camera_filename_stays_a_plain_alt(self):
        self.assertEqual(GENERATOR.deterministic_attachment_alt({"filename": "IMG_1234.jpg"}), "Dirigo race photo.")

    def test_word_filename_is_used_in_the_alt(self):
        alt = GENERATOR.deterministic_attachment_alt({"filename": "beach-to-beacon-finish.jpg"})
        self.assertEqual(alt, "Dirigo race photo from beach to beacon finish.")

    def test_attachment_caption_uses_person_and_race_tags(self):
        content = (
            "---\n"
            'title: "Bethanie Brown 1:13:59 at Cambridgeside Cambridge Half — big half PR"\n'
            "tags:\n"
            '  - "Cambridge Half Marathon"\n'
            '  - "Bethanie Brown"\n'
            "---\n\n"
            "Body.\n"
        )
        alt = GENERATOR.attachment_caption(content, {
            "filename": "bethanielily13-1793573442-4021107814289544756-412070443.jpg",
        })
        self.assertEqual(alt, "Bethanie Brown at the Cambridge Half Marathon.")

    def test_rename_keeps_a_descriptive_alt(self):
        tiny_png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        )
        old_path = "assets/images/email/2026-11-02/photo.jpg"
        content = (
            "---\n"
            'title: "Bethanie Brown at Cambridge Half"\n'
            "layout_style: single\n"
            "image:\n"
            f"  src: {old_path}\n"
            '  alt: "Bethanie Brown smiles after the Cambridge Half Marathon."\n'
            "tags:\n"
            '  - "Cambridge Half Marathon"\n'
            '  - "Bethanie Brown"\n'
            "---\n\n"
            "Body.\n"
        )
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(GENERATOR, "ROOT", Path(directory)):
            (Path(directory) / old_path).parent.mkdir(parents=True, exist_ok=True)
            (Path(directory) / old_path).write_bytes(tiny_png)
            staged = [{
                "path": old_path,
                "filename": "bethanielily13-1793573442.jpg",
                "content_type": "image/png",
                "size": "12",
            }]
            files = [{"path": "_posts/2026-11-01-bethanie.md", "content": content}]
            GENERATOR.rename_kept_attachments(staged, files, [old_path])
        self.assertIn('alt: "Bethanie Brown smiles after the Cambridge Half Marathon."', files[0]["content"])

    def test_rename_replaces_a_weak_alt_with_person_and_race(self):
        tiny_png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        )
        old_path = "assets/images/email/2026-11-02/photo.jpg"
        content = (
            "---\n"
            'title: "Bethanie Brown at Cambridge Half"\n'
            "layout_style: single\n"
            "image:\n"
            f"  src: {old_path}\n"
            '  alt: "Dirigo race photo."\n'
            "tags:\n"
            '  - "Cambridge Half Marathon"\n'
            '  - "Bethanie Brown"\n'
            "---\n\n"
            "Body.\n"
        )
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(GENERATOR, "ROOT", Path(directory)):
            (Path(directory) / old_path).parent.mkdir(parents=True, exist_ok=True)
            (Path(directory) / old_path).write_bytes(tiny_png)
            staged = [{
                "path": old_path,
                "filename": "bethanielily13-1793573442.jpg",
                "content_type": "image/png",
                "size": "12",
            }]
            files = [{"path": "_posts/2026-11-01-bethanie.md", "content": content}]
            GENERATOR.rename_kept_attachments(staged, files, [old_path])
        self.assertIn('alt: "Bethanie Brown at the Cambridge Half Marathon."', files[0]["content"])
        self.assertNotIn('alt: "Dirigo race photo."', files[0]["content"])


class SourceReminderTests(unittest.TestCase):
    def test_a_discord_reminder_clause_is_dropped_from_the_note(self):
        files = [{
            "path": "_events/2026-11-07-saturday-long-run-dara-cumberland.md",
            "content": (
                "---\n"
                'title: "Saturday Long Run at Dara, Cumberland"\n'
                "date: 2026-11-07\n"
                'team_note: "Discord reminder for the Saturday meetup; meet at Dara around 8:00 AM. '
                'Routes include multiple loops to accommodate different paces and distances. All paces welcome."\n'
                "---\n"
            ),
        }]
        result: dict = {"assumptions": []}
        GENERATOR.omit_source_reminders(files, result)
        note = GENERATOR.front_matter_scalar(GENERATOR.front_matter_block(files[0]["content"]), "team_note")
        self.assertEqual(
            note,
            "Meet at Dara around 8:00 AM. Routes include multiple loops to accommodate different paces and distances. All paces welcome.",
        )
        self.assertTrue(result["assumptions"])

    def test_a_note_that_only_names_the_reminder_is_removed(self):
        files = [{
            "path": "_events/2026-11-07-example.md",
            "content": "---\ntitle: Example\ndate: 2026-11-07\nteam_note: This is the weekly reminder for the group run.\n---\n",
        }]
        GENERATOR.omit_source_reminders(files)
        self.assertNotIn("team_note:", files[0]["content"])

    def test_announcing_changes_on_discord_stays(self):
        note = (
            "Dave Ouellette leads the weekly run. Meet at the Inlet Road Parking Lot for whatever distance fits the day; "
            "occasional location changes are announced on Discord, Instagram stories, and club email."
        )
        files = [{
            "path": "_events/2026-07-18-payson-park-long-run.md",
            "content": f"---\ntitle: Saturday Long Run at Payson Park\nteam_note: {GENERATOR.yaml_double_quoted(note)}\n---\n",
        }]
        GENERATOR.omit_source_reminders(files)
        kept = GENERATOR.front_matter_scalar(GENERATOR.front_matter_block(files[0]["content"]), "team_note")
        self.assertEqual(kept, note)


class ReplacedSeriesDateTests(unittest.TestCase):
    SERIES = """---
title: Saturday Long Run at Payson Park
date: 2026-07-18
end_date: 2026-12-26
location: Inlet Road Parking Lot, Payson Park, Portland, ME
recurrence: Saturdays
skip_dates:
  - 2026-10-17
  - 2026-10-31
team_note: Dave Ouellette leads the weekly run.
---
"""
    ONE_OFF = """---
title: "Saturday Long Run at Dara, Cumberland"
date: 2026-11-07
location: "Dara, Cumberland, ME"
summary: "Saturday morning long run meeting at Dara in Cumberland."
---
"""

    def test_a_moved_long_run_skips_that_date_on_the_series(self):
        files = [{"path": "_events/2026-11-07-saturday-long-run-dara-cumberland.md", "content": self.ONE_OFF}]
        result: dict = {"assumptions": []}
        GENERATOR.omit_replaced_series_dates(
            files,
            {"_events/2026-07-18-payson-park-long-run.md": self.SERIES},
            result,
        )
        series = next(item for item in files if item["path"].endswith("payson-park-long-run.md"))
        self.assertIn("  - 2026-11-07\n", series["content"])
        self.assertIn("  - 2026-10-31\n", series["content"])
        self.assertIn("team_note: Dave Ouellette leads the weekly run.", series["content"])
        self.assertIn("Payson Park", series["content"])
        self.assertTrue(any("2026-11-07" in note for note in result["assumptions"]))

    def test_a_different_event_on_the_same_day_leaves_the_series(self):
        race = "---\ntitle: USATF New England XC Championships\ndate: 2026-11-07\nlocation: Cumberland, ME\n---\n"
        files = [{"path": "_events/2026-11-07-xc.md", "content": race}]
        GENERATOR.omit_replaced_series_dates(files, {"_events/2026-07-18-payson-park-long-run.md": self.SERIES})
        self.assertEqual([item["path"] for item in files], ["_events/2026-11-07-xc.md"])

    def test_an_already_skipped_week_is_left_alone(self):
        bug_light = "---\ntitle: Saturday Long Run at Bug Light\ndate: 2026-10-17\nlocation: Bug Light Park, South Portland, ME\n---\n"
        files = [{"path": "_events/2026-10-17-bug-light-long-run.md", "content": bug_light}]
        GENERATOR.omit_replaced_series_dates(files, {"_events/2026-07-18-payson-park-long-run.md": self.SERIES})
        self.assertEqual(len(files), 1)


if __name__ == "__main__":
    unittest.main()
