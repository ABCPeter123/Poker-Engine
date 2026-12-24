"""Coverage for the Vercel-hosted, no-persistence frame endpoints."""
from __future__ import annotations

from io import BytesIO
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from PIL import Image

from app import app


class HostedRecognizerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    @staticmethod
    def image_bytes() -> bytes:
        buf = BytesIO()
        Image.new("RGB", (420, 240), "white").save(buf, format="PNG")
        return buf.getvalue()

    @staticmethod
    def practice_headers(sequence: str = "1") -> dict[str, str]:
        return {
            "Origin": "https://testserver",
            "Host": "testserver",
            "X-Practice-Consent": "yes",
            "X-Frame-Session": "12345678-1234-1234-1234-123456789abc",
            "X-Frame-Sequence": sequence,
            "X-Frame-OCR": "no",
            "Content-Type": "image/png",
        }

    def test_health_and_ready_are_explicit_about_hosted_ocr(self):
        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json()["frame_storage"], "disabled")

        ready = self.client.post(
            "/api/practice-ready",
            headers=self.practice_headers(),
        )
        self.assertEqual(ready.status_code, 200)
        self.assertTrue(ready.json()["ready"])
        self.assertFalse(ready.json()["ocr"])

    def test_practice_frame_returns_sequence_and_unverified_candidates(self):
        with patch("app.normalize", side_effect=lambda image: image), patch("app._analyze", new=AsyncMock(return_value={"verified": False})):
            response = self.client.post(
                "/api/practice-frame",
                headers=self.practice_headers("7"),
                content=self.image_bytes(),
            )
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["sequence"], 7)
        self.assertFalse(body["ocr_sampled"])
        self.assertFalse(body["result"]["verified"])

    def test_saved_review_returns_input_provenance_without_saving_frame(self):
        data = self.image_bytes()
        with patch("app.normalize", side_effect=lambda image: image), patch("app._analyze", new=AsyncMock(return_value={"verified": False})):
            response = self.client.post(
                "/api/review-frame",
                headers={
                    "Origin": "https://testserver",
                    "Host": "testserver",
                    "Content-Type": "image/png",
                },
                content=data,
            )
        self.assertEqual(response.status_code, 200, response.text)
        provenance = response.json()["input_provenance"]
        self.assertEqual(provenance["bytes"], len(data))
        self.assertEqual(provenance["width"], 420)
        self.assertEqual(provenance["height"], 240)
        self.assertEqual(len(provenance["sha256"]), 64)

    def test_cross_origin_and_missing_consent_are_rejected(self):
        headers = self.practice_headers()
        headers["Origin"] = "https://untrusted.example"
        response = self.client.post("/api/practice-ready", headers=headers)
        self.assertEqual(response.status_code, 403)

        headers = self.practice_headers()
        del headers["X-Practice-Consent"]
        response = self.client.post("/api/practice-ready", headers=headers)
        self.assertEqual(response.status_code, 403)

    def test_invalid_image_is_rejected(self):
        response = self.client.post(
            "/api/practice-frame",
            headers=self.practice_headers(),
            content=b"not an image, but sufficiently long",
        )
        self.assertIn(response.status_code, {400, 415})


if __name__ == "__main__":
    unittest.main()
