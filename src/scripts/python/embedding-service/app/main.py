from __future__ import annotations

import logging
from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException, status

from .model_runtime import (
    EmbeddingOomError,
    encode_texts,
    get_loaded_model,
    get_loaded_reranker,
    has_loaded_embedding_model_once,
    is_embedding_model_loaded,
    resolve_device,
    resolve_rerank_device,
    rerank_documents,
)
from .schemas import (
    EmbeddingData,
    EmbeddingRequest,
    EmbeddingResponse,
    HealthResponse,
    ModelCard,
    ModelListResponse,
    RerankData,
    RerankRequest,
    RerankResponse,
    UsageData,
    normalize_inputs,
)
from .settings import get_settings

app = FastAPI(title="Exomem Embedding Service", version="0.1.0")
logger = logging.getLogger("uvicorn.error")


def require_authorization(
    authorization: Annotated[str | None, Header()] = None,
) -> None:
    configured_api_key = get_settings().api_key

    if configured_api_key is None:
        return

    expected_header = f"Bearer {configured_api_key}"

    if authorization != expected_header:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing API key",
        )


def require_rerank_authorization(
    authorization: Annotated[str | None, Header()] = None,
) -> None:
    configured_api_key = get_settings().rerank_api_key

    if configured_api_key is None:
        return

    expected_header = f"Bearer {configured_api_key}"

    if authorization != expected_header:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing API key",
        )


def require_rerank_enabled() -> None:
    if get_settings().rerank_enabled:
        return

    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Reranking is disabled by default. Set RERANK_ENABLED=true to enable /v1/rerank.",
    )


def estimate_token_count(text: str) -> int:
    stripped = text.strip()

    if stripped == "":
        return 0

    word_count = len(stripped.split())
    char_estimate = (len(stripped) + 3) // 4

    return max(1, round((word_count + char_estimate) / 2))


@app.on_event("startup")
def warm_model() -> None:
    settings = get_settings()
    loaded = get_loaded_model()
    loaded_reranker = (
        get_loaded_reranker()
        if settings.rerank_enabled and settings.rerank_warm_on_startup
        else None
    )
    logger.info(
        "Embedding service startup model=%s device=%s configured_dtype=%s effective_dtype=%s batch_size=%d embedding_profile_mode=%s rerank_enabled=%s rerank_model=%s rerank_device=%s rerank_batch_size=%d rerank_warm=%s",
        loaded.model_name,
        loaded.device,
        loaded.configured_dtype,
        loaded.parameter_dtype,
        settings.batch_size,
        settings.embedding_profile_mode,
        settings.rerank_enabled,
        settings.rerank_model_name if loaded_reranker is None else loaded_reranker.model_name,
        settings.rerank_device if loaded_reranker is None else loaded_reranker.device,
        settings.rerank_batch_size,
        settings.rerank_warm_on_startup,
    )


@app.get("/healthz", response_model=HealthResponse)
def get_health() -> HealthResponse:
    settings = get_settings()
    embedding_device = resolve_device(settings.device)
    rerank_device = resolve_rerank_device(settings)
    service_ready = has_loaded_embedding_model_once()
    model_loaded = is_embedding_model_loaded()

    return HealthResponse(
        status="ok" if service_ready else "warming",
        model=settings.model_name,
        device=embedding_device,
        model_loaded=model_loaded,
        rerank_model=settings.rerank_model_name,
        rerank_device=rerank_device,
    )


@app.get("/v1/models", response_model=ModelListResponse)
def list_models(
    _authorized: None = Depends(require_authorization),
) -> ModelListResponse:
    settings = get_settings()
    rerank_cards = (
        [ModelCard(id=settings.rerank_model_name)] if settings.rerank_enabled else []
    )

    return ModelListResponse(data=[ModelCard(id=settings.model_name), *rerank_cards])


@app.post("/v1/embeddings", response_model=EmbeddingResponse)
def create_embeddings(
    request: EmbeddingRequest,
    _authorized: None = Depends(require_authorization),
) -> EmbeddingResponse:
    settings = get_settings()
    loaded_model_name = settings.model_name
    loaded_device = resolve_device(settings.device)

    requested_model = request.model
    if requested_model is not None and requested_model != loaded_model_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Requested model '{requested_model}' is not loaded. "
                f"Loaded model is '{loaded_model_name}'."
            ),
        )

    if request.dimensions is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="dimensions override is not supported by this service",
        )

    if request.encoding_format not in {None, "float"}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only float encoding_format is supported",
        )

    inputs = normalize_inputs(request.input)
    try:
        vectors = encode_texts(inputs, settings)
    except EmbeddingOomError as error:
        attempted_devices = ",".join(error.attempted_devices)
        guidance = (
            "Try restarting the service, freeing system memory, lowering EMBEDDING_BATCH_SIZE, "
            "or setting EMBEDDING_DEVICE=cpu. "
            if error.final_device != "cpu"
            else "Try restarting the service, freeing system memory, lowering EMBEDDING_BATCH_SIZE, "
            "or using a smaller embedding model. "
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Embedding service ran out of memory. "
                f"{guidance}"
                f"final_device={error.final_device} attempted_devices={attempted_devices} "
                f"model={error.model_name} error={error.original_error_message}"
            ),
        ) from error
    except RuntimeError as error:
        if "out of memory" not in str(error).lower():
            raise

        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Embedding service ran out of memory. "
                "Try restarting the service, freeing system memory, lowering EMBEDDING_BATCH_SIZE, "
                "or setting EMBEDDING_DEVICE=cpu. "
                f"device={loaded_device} model={loaded_model_name} error={error}"
            ),
        ) from error
    usage_tokens = sum(estimate_token_count(text) for text in inputs)

    return EmbeddingResponse(
        model=loaded_model_name,
        data=[
            EmbeddingData(index=index, embedding=vector)
            for index, vector in enumerate(vectors)
        ],
        usage=UsageData(prompt_tokens=usage_tokens, total_tokens=usage_tokens),
    )


@app.post("/v1/rerank", response_model=RerankResponse)
def rerank(
    request: RerankRequest,
    _rerank_enabled: None = Depends(require_rerank_enabled),
    _authorized: None = Depends(require_rerank_authorization),
) -> RerankResponse:
    settings = get_settings()
    loaded = get_loaded_reranker()

    requested_model = request.model
    if requested_model is not None and requested_model != loaded.model_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Requested model '{requested_model}' is not loaded. "
                f"Loaded model is '{loaded.model_name}'."
            ),
        )

    if request.top_n is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="top_n is not supported; /v1/rerank returns one score per input document.",
        )

    try:
        scores = rerank_documents(request.query, request.documents, settings)
    except RuntimeError as error:
        if "out of memory" not in str(error).lower():
            raise

        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Reranker ran out of memory. "
                "Try restarting the service, freeing system memory, lowering RERANK_BATCH_SIZE, "
                "or setting RERANK_DEVICE=cpu. "
                f"device={loaded.device} model={loaded.model_name} error={error}"
            ),
        ) from error
    except ValueError as error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Reranker request failed due to model configuration/runtime constraints. "
                "Try lowering RERANK_BATCH_SIZE=1 or setting RERANK_DEVICE=cpu. "
                f"device={loaded.device} model={loaded.model_name} error={error}"
            ),
        ) from error

    return RerankResponse(
        model=loaded.model_name,
        data=[RerankData(index=index, score=score) for index, score in enumerate(scores)],
    )
