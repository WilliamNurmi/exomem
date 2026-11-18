from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, model_validator


class EmbeddingRequest(BaseModel):
    input: str | list[str]
    model: str | None = None
    encoding_format: str | None = None
    dimensions: int | None = None
    user: str | None = None

    @model_validator(mode="after")
    def validate_inputs(self) -> "EmbeddingRequest":
        normalized = normalize_inputs(self.input)

        if len(normalized) == 0:
            raise ValueError("input must not be empty")

        return self


class RerankRequest(BaseModel):
    model: str | None = None
    query: str
    documents: list[str]
    top_n: int | None = None
    user: str | None = None

    @model_validator(mode="after")
    def validate_request(self) -> "RerankRequest":
        if self.query.strip() == "":
            raise ValueError("query must not be empty")

        if len(self.documents) == 0:
            raise ValueError("documents must not be empty")

        if self.top_n is not None and self.top_n <= 0:
            raise ValueError("top_n must be a positive integer when provided")

        return self


class EmbeddingData(BaseModel):
    object: Literal["embedding"] = "embedding"
    index: int
    embedding: list[float]


class UsageData(BaseModel):
    prompt_tokens: int
    total_tokens: int


class EmbeddingResponse(BaseModel):
    object: Literal["list"] = "list"
    model: str
    data: list[EmbeddingData]
    usage: UsageData


class RerankData(BaseModel):
    index: int
    score: float


class RerankResponse(BaseModel):
    model: str
    data: list[RerankData]


class HealthResponse(BaseModel):
    status: Literal["ok", "warming"]
    model: str
    device: str
    model_loaded: bool
    rerank_model: str
    rerank_device: str


class ModelCard(BaseModel):
    id: str
    object: Literal["model"] = "model"


class ModelListResponse(BaseModel):
    object: Literal["list"] = "list"
    data: list[ModelCard]


def normalize_inputs(value: str | list[str]) -> list[str]:
    if isinstance(value, str):
        return [value]

    return value
