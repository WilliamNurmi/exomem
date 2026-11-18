from __future__ import annotations

import gc
from dataclasses import dataclass
from functools import lru_cache
import logging
import math
from threading import Lock
import time

import torch
from sentence_transformers import CrossEncoder, SentenceTransformer

from .settings import ServiceSettings, get_settings

logger = logging.getLogger("uvicorn.error")
_MPS_MODEL_LOCK = Lock()
_EMBEDDING_STATE_LOCK = Lock()
_EMBEDDING_PROFILE_STATE_LOCK = Lock()
_RERANK_STATE_LOCK = Lock()
_FORCE_RERANK_CPU = False
_HAS_LOADED_EMBEDDING_MODEL = False
MPS_UNUSED_CACHE_TRIM_THRESHOLD_BYTES = 2 * 1024**3
_EMBEDDING_PROFILE_PEAKS: dict[str, float | int] = {}


@dataclass(frozen=True)
class LoadedModel:
    model_name: str
    device: str
    configured_dtype: str
    parameter_dtype: str
    encoder: SentenceTransformer


@dataclass(frozen=True)
class LoadedReranker:
    model_name: str
    device: str
    encoder: CrossEncoder


@dataclass(frozen=True)
class EmbeddingOomError(RuntimeError):
    model_name: str
    final_device: str
    attempted_devices: tuple[str, ...]
    original_error_message: str

    def __str__(self) -> str:
        attempted = ",".join(self.attempted_devices)
        return (
            "Embedding encode ran out of memory "
            f"model={self.model_name} final_device={self.final_device} attempted_devices={attempted} "
            f"error={self.original_error_message}"
        )


def mark_embedding_model_loaded() -> None:
    global _HAS_LOADED_EMBEDDING_MODEL
    with _EMBEDDING_STATE_LOCK:
        _HAS_LOADED_EMBEDDING_MODEL = True


def has_loaded_embedding_model_once() -> bool:
    with _EMBEDDING_STATE_LOCK:
        return _HAS_LOADED_EMBEDDING_MODEL


def load_embedding_model(
    *,
    model_name: str,
    device: str,
    configured_dtype: str,
    trust_remote_code: bool,
) -> LoadedModel:
    resolved_torch_dtype = resolve_embedding_torch_dtype(
        configured_dtype,
        device,
    )

    encoder = SentenceTransformer(
        model_name,
        device=device,
        trust_remote_code=trust_remote_code,
        model_kwargs={"dtype": resolved_torch_dtype},
    )
    parameter_dtype = resolve_parameter_dtype_label(encoder)
    mark_embedding_model_loaded()

    return LoadedModel(
        model_name=model_name,
        device=device,
        configured_dtype=configured_dtype,
        parameter_dtype=parameter_dtype,
        encoder=encoder,
    )


def resolve_device(configured_device: str) -> str:
    if configured_device != "auto":
        return configured_device

    if torch.cuda.is_available():
        return "cuda"

    mps = getattr(torch.backends, "mps", None)

    if mps is not None and mps.is_available():
        return "mps"

    return "cpu"


def resolve_embedding_torch_dtype(
    configured_dtype: str,
    resolved_device: str,
) -> torch.dtype:
    if configured_dtype == "fp16":
        return torch.float16

    if configured_dtype == "fp32":
        return torch.float32

    if configured_dtype == "bf16":
        return torch.bfloat16

    if configured_dtype == "auto":
        return torch.float16 if resolved_device in {"cuda", "mps"} else torch.float32

    raise ValueError(
        f"Unsupported embedding dtype '{configured_dtype}'. Expected one of: fp16, fp32, bf16, auto."
    )


def resolve_parameter_dtype_label(encoder: SentenceTransformer) -> str:
    parameter_dtypes = sorted({str(parameter.dtype) for parameter in encoder.parameters()})

    if len(parameter_dtypes) == 0:
        return "unknown"

    return ",".join(parameter_dtypes)


@lru_cache(maxsize=1)
def get_loaded_model() -> LoadedModel:
    settings = get_settings()
    resolved_device = resolve_device(settings.device)
    return load_embedding_model(
        model_name=settings.model_name,
        device=resolved_device,
        configured_dtype=settings.embedding_dtype,
        trust_remote_code=settings.trust_remote_code,
    )


def is_embedding_model_loaded() -> bool:
    return get_loaded_model.cache_info().currsize > 0


@lru_cache(maxsize=1)
def get_loaded_reranker() -> LoadedReranker:
    settings = get_settings()
    resolved_device = resolve_rerank_device(settings)

    encoder = CrossEncoder(
        settings.rerank_model_name,
        device=resolved_device,
        trust_remote_code=settings.rerank_trust_remote_code,
    )
    configure_reranker_padding(encoder, settings.rerank_model_name)

    return LoadedReranker(
        model_name=settings.rerank_model_name,
        device=resolved_device,
        encoder=encoder,
    )


def encode_texts(
    inputs: list[str],
    settings: ServiceSettings,
) -> list[list[float]]:
    if resolve_device(settings.device) == "mps":
        with _MPS_MODEL_LOCK:
            model = get_loaded_model()
            vectors = encode_texts_with_batch_fallback(
                model,
                inputs,
                settings,
                allow_cpu_fallback=True,
            )
            if vectors is not None:
                return vectors

            original_device = model.device
            model_name = model.model_name
            get_loaded_model.cache_clear()
            del model
            maybe_empty_device_cache(original_device)
            gc.collect()

            return retry_embedding_request_on_cpu(
                original_device=original_device,
                model_name=model_name,
                inputs=inputs,
                settings=settings,
            )

    model = get_loaded_model()
    return encode_texts_with_batch_fallback(model, inputs, settings)


def encode_texts_with_batch_fallback(
    model: LoadedModel,
    inputs: list[str],
    settings: ServiceSettings,
    *,
    initial_batch_size: int | None = None,
    allow_cpu_fallback: bool = True,
) -> list[list[float]] | None:
    configured_batch_size = max(
        1,
        settings.batch_size if initial_batch_size is None else initial_batch_size,
    )
    batch_size = configured_batch_size
    input_count = len(inputs)
    total_chars = sum(len(text) for text in inputs)
    max_chars = max((len(text) for text in inputs), default=0)

    while True:
        try:
            pre_encode_memory = read_mps_memory_snapshot(model.device)
            started_at = time.perf_counter()
            with torch.inference_mode():
                embeddings = model.encoder.encode(
                    inputs,
                    batch_size=batch_size,
                    normalize_embeddings=True,
                    convert_to_numpy=True,
                    show_progress_bar=False,
                )
            encoded_at = time.perf_counter()
            # torch.mps exposes current/driver snapshots but not a per-request peak counter.
            post_encode_memory = read_mps_memory_snapshot(model.device)

            vectors = embeddings.tolist()
            converted_at = time.perf_counter()
            del embeddings
            trimmed_mps_cache = False
            trim_ms: float | None = None
            if should_trim_mps_cache(post_encode_memory):
                trim_started_at = time.perf_counter()
                maybe_empty_device_cache(model.device)
                trimmed_mps_cache = True
                trim_ms = (time.perf_counter() - trim_started_at) * 1000
            post_cleanup_memory = read_mps_memory_snapshot(model.device)
            completed_at = time.perf_counter()

            if settings.embedding_profile_mode != "off":
                encode_ms = (encoded_at - started_at) * 1000
                convert_ms = (converted_at - encoded_at) * 1000
                total_ms = (completed_at - started_at) * 1000
                metrics = EmbeddingProfileMetrics(
                    total_chars=total_chars,
                    max_chars=max_chars,
                    encode_ms=encode_ms,
                    convert_ms=convert_ms,
                    trim_ms=trim_ms,
                    total_ms=total_ms,
                    mps_post_encode_current_bytes=read_snapshot_metric(
                        post_encode_memory,
                        "current_allocated_bytes",
                    ),
                    mps_post_encode_driver_bytes=read_snapshot_metric(
                        post_encode_memory,
                        "driver_allocated_bytes",
                    ),
                )
                peak_reasons = resolve_embedding_profile_peak_reasons(
                    settings.embedding_profile_mode,
                    metrics,
                )

                if should_log_embedding_profile(
                    settings.embedding_profile_mode,
                    peak_reasons,
                ):
                    logger.info(
                        "encode inputs=%d total_chars=%d max_chars=%d batch_size=%d device=%s encode_ms=%.1f convert_ms=%.1f total_ms=%.1f%s",
                        input_count,
                        total_chars,
                        max_chars,
                        batch_size,
                        model.device,
                        encode_ms,
                        convert_ms,
                        total_ms,
                        build_embedding_profile_log_suffix(
                            trimmed_mps_cache=trimmed_mps_cache,
                            trim_ms=trim_ms,
                            pre_encode_memory=pre_encode_memory,
                            post_encode_memory=post_encode_memory,
                            post_cleanup_memory=post_cleanup_memory,
                            peak_reasons=peak_reasons,
                        ),
                    )

            return vectors
        except RuntimeError as error:
            if not is_oom_error(error):
                raise

            maybe_empty_device_cache(model.device)

            if batch_size <= 1:
                if allow_cpu_fallback and model.device == "mps":
                    logger.warning(
                        "Embedding encode OOM on device=%s model=%s batch_size=%d inputs=%d; releasing mps model before cpu retry",
                        model.device,
                        model.model_name,
                        batch_size,
                        len(inputs),
                    )
                    return None

                logger.exception(
                    "Embedding encode OOM on device=%s model=%s batch_size=%d inputs=%d; no smaller batch size available",
                    model.device,
                    model.model_name,
                    batch_size,
                    len(inputs),
                )
                raise EmbeddingOomError(
                    model_name=model.model_name,
                    final_device=model.device,
                    attempted_devices=(model.device,),
                    original_error_message=str(error),
                ) from error

            next_batch_size = max(1, batch_size // 2)
            logger.warning(
                "Embedding encode OOM on device=%s model=%s batch_size=%d inputs=%d; retrying with batch_size=%d (next request starts at configured_batch_size=%d)",
                model.device,
                model.model_name,
                batch_size,
                len(inputs),
                next_batch_size,
                configured_batch_size,
            )
            batch_size = next_batch_size


def retry_embedding_request_on_cpu(
    *,
    original_device: str,
    model_name: str,
    inputs: list[str],
    settings: ServiceSettings,
) -> list[list[float]]:
    fallback_configured_dtype = resolve_embedding_cpu_fallback_dtype(
        settings.embedding_dtype,
    )

    logger.warning(
        "Embedding OOM persisted at batch_size=1 on device=%s model=%s; retrying current request on cpu with dtype=%s",
        original_device,
        model_name,
        fallback_configured_dtype,
    )

    try:
        fallback_model = load_embedding_model(
            model_name=model_name,
            device="cpu",
            configured_dtype=fallback_configured_dtype,
            trust_remote_code=settings.trust_remote_code,
        )
    except RuntimeError as error:
        if not is_oom_error(error):
            raise

        raise EmbeddingOomError(
            model_name=model_name,
            final_device="cpu",
            attempted_devices=(original_device, "cpu"),
            original_error_message=str(error),
        ) from error

    try:
        result = encode_texts_with_batch_fallback(
            model=fallback_model,
            inputs=inputs,
            settings=settings,
            initial_batch_size=1,
            allow_cpu_fallback=False,
        )
    except EmbeddingOomError as error:
        raise EmbeddingOomError(
            model_name=model_name,
            final_device=error.final_device,
            attempted_devices=(original_device, *error.attempted_devices),
            original_error_message=error.original_error_message,
        ) from error

    if result is None:
        raise RuntimeError(
            "Embedding CPU fallback returned no vectors without raising an OOM error."
        )

    return result


def rerank_documents(
    query: str,
    documents: list[str],
    settings: ServiceSettings,
) -> list[float]:
    reranker = get_loaded_reranker()
    if reranker.device == "mps":
        with _MPS_MODEL_LOCK:
            return rerank_documents_with_batch_fallback(
                reranker=reranker,
                query=query,
                documents=documents,
                settings=settings,
            )

    return rerank_documents_with_batch_fallback(
        reranker=reranker,
        query=query,
        documents=documents,
        settings=settings,
    )


def rerank_documents_with_batch_fallback(
    reranker: LoadedReranker,
    query: str,
    documents: list[str],
    settings: ServiceSettings,
) -> list[float]:
    configured_batch_size = max(1, settings.rerank_batch_size)
    batch_size = configured_batch_size
    pairs = [(query, document) for document in documents]

    while True:
        try:
            started_at = time.perf_counter()
            with torch.inference_mode():
                raw_scores = reranker.encoder.predict(
                    pairs,
                    batch_size=batch_size,
                    show_progress_bar=False,
                )
            scored_at = time.perf_counter()

            scores = normalize_rerank_scores(raw_scores, expected_count=len(documents))
            converted_at = time.perf_counter()

            if settings.rerank_profile:
                score_ms = (scored_at - started_at) * 1000
                convert_ms = (converted_at - scored_at) * 1000
                total_ms = (converted_at - started_at) * 1000
                logger.info(
                    "rerank docs=%d batch_size=%d device=%s score_ms=%.1f convert_ms=%.1f total_ms=%.1f",
                    len(documents),
                    batch_size,
                    reranker.device,
                    score_ms,
                    convert_ms,
                    total_ms,
                )

            return scores
        except RuntimeError as error:
            if not is_oom_error(error):
                raise

            maybe_empty_device_cache(reranker.device)

            if batch_size <= 1:
                fallback_reranker = maybe_switch_reranker_to_cpu(
                    reranker=reranker,
                    query=query,
                    documents=documents,
                )
                if fallback_reranker is not None:
                    return rerank_documents_with_batch_fallback(
                        reranker=fallback_reranker,
                        query=query,
                        documents=documents,
                        settings=settings,
                    )

                logger.exception(
                    "Rerank OOM on device=%s model=%s batch_size=%d docs=%d; no smaller batch size available",
                    reranker.device,
                    reranker.model_name,
                    batch_size,
                    len(documents),
                )
                raise

            next_batch_size = max(1, batch_size // 2)
            logger.warning(
                "Rerank OOM on device=%s model=%s batch_size=%d docs=%d; retrying with batch_size=%d (next request starts at configured_batch_size=%d)",
                reranker.device,
                reranker.model_name,
                batch_size,
                len(documents),
                next_batch_size,
                configured_batch_size,
            )
            batch_size = next_batch_size
        except ValueError as error:
            if not is_padding_token_batch_error(error):
                raise

            if batch_size <= 1:
                raise

            logger.warning(
                "Rerank model=%s device=%s rejected batch_size=%d due to missing pad token config; retrying with batch_size=1",
                reranker.model_name,
                reranker.device,
                batch_size,
            )
            batch_size = 1


def normalize_rerank_scores(
    raw_scores: object,
    expected_count: int,
) -> list[float]:
    if hasattr(raw_scores, "tolist"):
        values = raw_scores.tolist()
    elif isinstance(raw_scores, list):
        values = raw_scores
    elif isinstance(raw_scores, tuple):
        values = list(raw_scores)
    else:
        values = list(raw_scores)  # type: ignore[arg-type]

    if len(values) != expected_count:
        raise RuntimeError(
            f"Reranker score count mismatch: expected {expected_count}, got {len(values)}."
        )

    return [extract_scalar_score(value) for value in values]


def extract_scalar_score(value: object) -> float:
    if isinstance(value, bool):
        raise RuntimeError("Reranker returned boolean score.")

    if isinstance(value, (int, float)):
        return float(value)

    if isinstance(value, (list, tuple)):
        if len(value) == 0:
            raise RuntimeError("Reranker returned empty score row.")
        tail = value[-1]
        if isinstance(tail, bool) or not isinstance(tail, (int, float)):
            raise RuntimeError(
                f"Reranker score row contains non-numeric tail value: {tail!r}."
            )
        return float(tail)

    raise RuntimeError(f"Reranker returned unsupported score type: {type(value)!r}.")


def maybe_empty_device_cache(device: str) -> None:
    if device == "cuda" and torch.cuda.is_available():
        torch.cuda.empty_cache()

    if device == "mps":
        mps = getattr(torch, "mps", None)
        if mps is not None and hasattr(mps, "empty_cache"):
            mps.empty_cache()


@dataclass(frozen=True)
class MpsMemorySnapshot:
    current_allocated_bytes: int | None
    driver_allocated_bytes: int | None
    recommended_max_bytes: int | None


@dataclass(frozen=True)
class EmbeddingProfileMetrics:
    total_chars: int
    max_chars: int
    encode_ms: float
    convert_ms: float
    trim_ms: float | None
    total_ms: float
    mps_post_encode_current_bytes: int | None
    mps_post_encode_driver_bytes: int | None


def read_mps_memory_snapshot(device: str) -> MpsMemorySnapshot | None:
    if device != "mps":
        return None

    mps = getattr(torch, "mps", None)
    if mps is None:
        return None

    current_allocated_bytes = read_optional_mps_metric(
        mps,
        "current_allocated_memory",
    )
    driver_allocated_bytes = read_optional_mps_metric(
        mps,
        "driver_allocated_memory",
    )
    recommended_max_bytes = read_optional_mps_metric(
        mps,
        "recommended_max_memory",
    )

    if (
        current_allocated_bytes is None
        and driver_allocated_bytes is None
        and recommended_max_bytes is None
    ):
        return None

    return MpsMemorySnapshot(
        current_allocated_bytes=current_allocated_bytes,
        driver_allocated_bytes=driver_allocated_bytes,
        recommended_max_bytes=recommended_max_bytes,
    )


def read_optional_mps_metric(mps: object, attribute_name: str) -> int | None:
    metric = getattr(mps, attribute_name, None)
    if metric is None or not callable(metric):
        return None

    try:
        raw_value = metric()
    except Exception:
        return None

    return raw_value if isinstance(raw_value, int) else None


def format_mps_memory_snapshot(
    prefix: str,
    snapshot: MpsMemorySnapshot | None,
) -> str:
    if snapshot is None:
        return ""

    current_allocated_gb = format_bytes_as_gb(snapshot.current_allocated_bytes)
    driver_allocated_gb = format_bytes_as_gb(snapshot.driver_allocated_bytes)
    recommended_max_gb = format_bytes_as_gb(snapshot.recommended_max_bytes)

    return (
        f"{prefix}_current_gb={current_allocated_gb}"
        f" {prefix}_driver_gb={driver_allocated_gb}"
        f" {prefix}_recommended_gb={recommended_max_gb}"
    )


def format_bytes_as_gb(value: int | None) -> str:
    if value is None:
        return "na"

    gibibytes = value / (1024**3)
    if not math.isfinite(gibibytes):
        return "na"

    return f"{gibibytes:.2f}"


def read_snapshot_metric(
    snapshot: MpsMemorySnapshot | None,
    attribute_name: str,
) -> int | None:
    if snapshot is None:
        return None

    value = getattr(snapshot, attribute_name)
    return value if isinstance(value, int) else None


def resolve_embedding_profile_peak_reasons(
    mode: str,
    metrics: EmbeddingProfileMetrics,
) -> tuple[str, ...]:
    if mode != "peaks":
        return ()

    peak_updates = (
        ("total_chars", metrics.total_chars),
        ("max_chars", metrics.max_chars),
        ("encode_ms", metrics.encode_ms),
        ("convert_ms", metrics.convert_ms),
        ("trim_ms", metrics.trim_ms),
        ("total_ms", metrics.total_ms),
        ("mps_post_encode_current_bytes", metrics.mps_post_encode_current_bytes),
        ("mps_post_encode_driver_bytes", metrics.mps_post_encode_driver_bytes),
    )

    with _EMBEDDING_PROFILE_STATE_LOCK:
        peak_reasons: list[str] = []
        for key, raw_value in peak_updates:
            if raw_value is None:
                continue

            previous_peak = _EMBEDDING_PROFILE_PEAKS.get(key)
            if previous_peak is not None and raw_value <= previous_peak:
                continue

            _EMBEDDING_PROFILE_PEAKS[key] = raw_value
            peak_reasons.append(key)

    return tuple(peak_reasons)


def should_log_embedding_profile(
    mode: str,
    peak_reasons: tuple[str, ...],
) -> bool:
    if mode == "all":
        return True

    if mode == "peaks":
        return len(peak_reasons) > 0

    return False


def build_embedding_profile_log_suffix(
    *,
    trimmed_mps_cache: bool,
    trim_ms: float | None,
    pre_encode_memory: MpsMemorySnapshot | None,
    post_encode_memory: MpsMemorySnapshot | None,
    post_cleanup_memory: MpsMemorySnapshot | None,
    peak_reasons: tuple[str, ...],
) -> str:
    suffix_parts = [
        "trimmed_mps_cache=true" if trimmed_mps_cache else "",
        (
            f"trim_ms={trim_ms:.1f}"
            if trim_ms is not None
            else ""
        ),
        (
            f"peak_reasons={','.join(peak_reasons)}"
            if len(peak_reasons) > 0
            else ""
        ),
        format_mps_memory_snapshot("mps_before", pre_encode_memory),
        format_mps_memory_snapshot("mps_post_encode", post_encode_memory),
        format_mps_memory_snapshot("mps_after_cleanup", post_cleanup_memory),
    ]
    rendered_suffix = " ".join(part for part in suffix_parts if part != "")

    return f" {rendered_suffix}" if rendered_suffix != "" else ""


def should_trim_mps_cache(snapshot: MpsMemorySnapshot | None) -> bool:
    if snapshot is None:
        return False

    if (
        snapshot.current_allocated_bytes is None
        or snapshot.driver_allocated_bytes is None
    ):
        return False

    unused_cached_bytes = (
        snapshot.driver_allocated_bytes - snapshot.current_allocated_bytes
    )

    return unused_cached_bytes >= MPS_UNUSED_CACHE_TRIM_THRESHOLD_BYTES


def is_oom_error(error: RuntimeError) -> bool:
    return "out of memory" in str(error).lower()


def resolve_embedding_cpu_fallback_dtype(configured_dtype: str) -> str:
    if configured_dtype in {"fp16", "bf16"}:
        return "fp32"

    return configured_dtype


def resolve_rerank_device(settings: ServiceSettings) -> str:
    return resolve_device(
        "cpu"
        if should_force_rerank_cpu()
        else settings.rerank_device,
    )


def should_force_rerank_cpu() -> bool:
    with _RERANK_STATE_LOCK:
        return _FORCE_RERANK_CPU


def maybe_switch_reranker_to_cpu(
    reranker: LoadedReranker,
    query: str,
    documents: list[str],
) -> LoadedReranker | None:
    if reranker.device != "mps":
        return None

    global _FORCE_RERANK_CPU
    switched_mode_for_this_attempt = False
    with _RERANK_STATE_LOCK:
        if not _FORCE_RERANK_CPU:
            _FORCE_RERANK_CPU = True
            switched_mode_for_this_attempt = True
            get_loaded_reranker.cache_clear()
            logger.warning(
                "Rerank OOM persisted at batch_size=1 on device=mps model=%s; switching reranker device to cpu for subsequent requests",
                reranker.model_name,
            )

    maybe_empty_device_cache("mps")
    gc.collect()

    try:
        fallback_reranker = get_loaded_reranker()
    except Exception:
        rollback_reranker_device_switch(
            switched_mode_for_this_attempt=switched_mode_for_this_attempt,
            model_name=reranker.model_name,
        )
        raise

    if fallback_reranker.device == "cpu":
        logger.warning(
            "Retrying rerank request on cpu after mps OOM model=%s docs=%d query_chars=%d",
            fallback_reranker.model_name,
            len(documents),
            len(query),
        )
        return fallback_reranker

    rollback_reranker_device_switch(
        switched_mode_for_this_attempt=switched_mode_for_this_attempt,
        model_name=reranker.model_name,
    )
    logger.error(
        "Rerank fallback misconfigured: expected cpu reranker but loaded device=%s model=%s",
        fallback_reranker.device,
        fallback_reranker.model_name,
    )
    return None


def rollback_reranker_device_switch(
    switched_mode_for_this_attempt: bool,
    model_name: str,
) -> None:
    if not switched_mode_for_this_attempt:
        return

    global _FORCE_RERANK_CPU
    with _RERANK_STATE_LOCK:
        _FORCE_RERANK_CPU = False
        get_loaded_reranker.cache_clear()

    logger.warning(
        "Rerank cpu fallback activation failed; reverted forced cpu mode model=%s",
        model_name,
    )


def is_padding_token_batch_error(error: ValueError) -> bool:
    return "no padding token is defined" in str(error).lower()


def configure_reranker_padding(
    encoder: CrossEncoder,
    model_name: str,
) -> None:
    tokenizer = encoder.tokenizer
    model_config = encoder.model.config
    tokenizer_pad_token_id = tokenizer.pad_token_id

    if tokenizer_pad_token_id is None:
        fallback_pad_token = (
            tokenizer.eos_token
            if tokenizer.eos_token is not None
            else tokenizer.sep_token
        )
        if fallback_pad_token is not None:
            tokenizer.pad_token = fallback_pad_token
            tokenizer_pad_token_id = tokenizer.pad_token_id
            logger.warning(
                "Reranker model=%s had no tokenizer pad token; set pad_token=%r pad_token_id=%s",
                model_name,
                fallback_pad_token,
                tokenizer_pad_token_id,
            )

    if tokenizer_pad_token_id is None:
        logger.warning(
            "Reranker model=%s has no tokenizer pad token; requests may require batch_size=1",
            model_name,
        )
        return

    model_pad_token_id = getattr(model_config, "pad_token_id", None)
    if model_pad_token_id != tokenizer_pad_token_id:
        model_config.pad_token_id = tokenizer_pad_token_id
        logger.info(
            "Reranker model=%s configured pad_token_id=%s (was %s)",
            model_name,
            tokenizer_pad_token_id,
            model_pad_token_id,
        )
