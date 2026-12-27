"""Pydantic v2 request and response schemas."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class FolderScanRequest(BaseModel):
    path: str
    recursive: bool = True


class FolderAnalyzeRequest(BaseModel):
    folder_id: int
    mode: Literal["both", "embeddings_only", "api_only", "zero_shot_local"] = "both"
    force_reanalyze: bool = False
    limit: int | None = None


class ProviderUpdateModel(BaseModel):
    id: str
    enabled: bool | None = None
    priority: int | None = None
    model: str | None = None
    api_key: str | None = None
    clear_key: bool = False
    account_id: str | None = None
    base_url: str | None = None


class SettingsUpdateRequest(BaseModel):
    active_architecture: Literal["lightweight", "hybrid"] | None = None
    local_device: Literal["auto", "gpu", "cpu"] | None = None
    max_upload_px: Literal[512, 768, 1024] | None = None
    api_rpm_limit: int | None = Field(default=None, ge=1, le=120)
    skip_duplicate_ai_calls: bool | None = None
    similarity_threshold: float | None = Field(default=None, ge=0.3, le=0.99)
    duplicate_hamming_threshold: int | None = Field(default=None, ge=0, le=16)
    providers: list[ProviderUpdateModel] | None = None


class ProviderTestRequest(BaseModel):
    api_key: str | None = None
    model: str | None = None
    account_id: str | None = None
    base_url: str | None = None


class RenamePreviewRequest(BaseModel):
    photo_ids: list[int]
    pattern: str = "{name}"
    prefix: str = ""
    suffix: str = ""
    find_text: str = ""
    replace_text: str = ""
    slugify: bool = False
    start_index: int = 1


class OperationItem(BaseModel):
    photo_id: int
    old_path: str
    new_path: str


class ExecutePlanRequest(BaseModel):
    op_type: Literal["rename", "move", "organize"] = "rename"
    operations: list[OperationItem]


class MovePreviewRequest(BaseModel):
    photo_ids: list[int]
    target_dir: str


class OrganizeProposeRequest(BaseModel):
    folder_id: int | None = None
    photo_ids: list[int] | None = None
    base_dir: str
    strategy: Literal["by_category", "by_year_category", "by_category_year"] = "by_category"
    include_uncategorized: bool = True
    rename_with_ai: bool = False
    custom_folder_names: dict[str, str] = Field(default_factory=dict)


class DeletePhotosRequest(BaseModel):
    photo_ids: list[int]


class BenchmarkRunRequest(BaseModel):
    folder_id: int
    sample_size: int = Field(default=25, ge=5, le=200)


class ApiMessage(BaseModel):
    ok: bool
    message: str
    data: dict[str, Any] | None = None
