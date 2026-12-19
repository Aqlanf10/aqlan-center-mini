#!/usr/bin/env python3
"""
حزمة التدريب الدقيق الكاملة بـ QLoRA / LoRA (Supervised Fine-Tuning) للنموذج اللغوي المحلي
للمساعد الذكي في AQLAN Center Mini.

يدعم عائلات النماذج المفتوحة الداعمة للعربية واستدعاء الأدوات:
  - Qwen/Qwen2.5-3B-Instruct (الخيار الموصى به المتوازن)
  - Qwen/Qwen2.5-7B-Instruct (لمحطات العمل بـ GPU 8-12GB VRAM)
  - google/gemma-3-4b-it
  - meta-llama/Llama-3.2-3B-Instruct

البيانات المستخدمة اصطناعية بالكامل (تُولَّد عبر `node ml/local-llm/generate_dataset.mjs`):
  - ml/local-llm/data/sft_chatml_train.jsonl
  - ml/local-llm/data/sft_chatml_val.jsonl

الاستخدام (على جهاز ببطاقة NVIDIA CUDA ≥ 8GB VRAM):
  pip install -r ml/local-llm/requirements.txt
  python ml/local-llm/train_qlora.py --config ml/local-llm/config.yaml
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import yaml


def main() -> None:
    parser = argparse.ArgumentParser(description="AQLAN Center Mini QLoRA Fine-Tuning Runner")
    parser.add_argument("--config", type=str, default="ml/local-llm/config.yaml")
    parser.add_argument("--dry-run", action="store_true", help="Validate config and dataset only")
    args = parser.parse_args()

    cfg_path = Path(args.config)
    cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))

    train_path = Path(cfg["dataset"]["train_file"])
    val_path = Path(cfg["dataset"]["val_file"])
    if not train_path.exists() or not val_path.exists():
        raise FileNotFoundError(
            "Dataset files not found. Run `node ml/local-llm/generate_dataset.mjs` first."
        )

    train_count = sum(1 for _ in train_path.open("r", encoding="utf-8"))
    val_count = sum(1 for _ in val_path.open("r", encoding="utf-8"))
    print(f"[QLoRA] Base model : {cfg['model']['base_model']}")
    print(f"[QLoRA] Train rows : {train_count} | Val rows : {val_count}")

    if args.dry_run:
        print("[QLoRA] Dry-run verification PASSED.")
        return

    import torch
    from datasets import load_dataset
    from peft import LoraConfig, prepare_model_for_kbit_training
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    from trl import SFTConfig, SFTTrainer

    if not torch.cuda.is_available():
        raise RuntimeError(
            "CUDA GPU is required for 4-bit QLoRA training. "
            "Use `python ml/local-llm/train_local_nlu.py` on CPU-only machines."
        )

    bnb_cfg = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16,
        bnb_4bit_use_double_quant=True,
    )

    model_id = cfg["model"]["base_model"]
    tokenizer = AutoTokenizer.from_pretrained(model_id, trust_remote_code=False)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    model = AutoModelForCausalLM.from_pretrained(
        model_id,
        quantization_config=bnb_cfg,
        device_map="auto",
        trust_remote_code=False,
    )
    model = prepare_model_for_kbit_training(model)

    lora_cfg = LoraConfig(
        r=cfg["lora"]["r"],
        lora_alpha=cfg["lora"]["alpha"],
        lora_dropout=cfg["lora"]["dropout"],
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=cfg["lora"]["target_modules"],
    )

    ds = load_dataset(
        "json",
        data_files={"train": str(train_path), "validation": str(val_path)},
    )

    output_dir = Path(cfg["training"]["output_dir"])
    output_dir.mkdir(parents=True, exist_ok=True)

    sft_cfg = SFTConfig(
        output_dir=str(output_dir),
        num_train_epochs=cfg["training"]["epochs"],
        per_device_train_batch_size=cfg["training"]["batch_size"],
        gradient_accumulation_steps=cfg["training"]["grad_accum"],
        learning_rate=float(cfg["training"]["learning_rate"]),
        lr_scheduler_type="cosine",
        warmup_ratio=0.05,
        logging_steps=25,
        eval_strategy="epoch",
        save_strategy="epoch",
        bf16=torch.cuda.is_bf16_supported(),
        fp16=not torch.cuda.is_bf16_supported(),
        max_length=cfg["training"]["max_seq_len"],
        report_to="none",
    )

    trainer = SFTTrainer(
        model=model,
        args=sft_cfg,
        train_dataset=ds["train"],
        eval_dataset=ds["validation"],
        processing_class=tokenizer,
        peft_config=lora_cfg,
    )

    train_result = trainer.train()
    eval_metrics = trainer.evaluate()
    trainer.save_model(str(output_dir / "lora_adapter"))
    tokenizer.save_pretrained(str(output_dir / "lora_adapter"))

    summary = {
        "base_model": model_id,
        "train_loss": train_result.training_loss,
        "eval_metrics": eval_metrics,
        "adapter_dir": str(output_dir / "lora_adapter"),
    }
    (output_dir / "qlora_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print("[QLoRA] Training complete:", json.dumps(summary))


if __name__ == "__main__":
    main()
