import { describe, expect, it } from "vitest";
import { deIdentifyClinicalContext } from "../lib/ai-tools/privacy";

describe("JSON contact field privacy (synthetic fixtures only)", () => {
  it.each(["", "\n", "\r\n"])("masks contact values and preserves adjacent clinical fields (%j)", (sep) => {
    const notes = [
      { patientPhone: "synthetic extension 1234", fdi: 42 },
      { mobile: 1234, dose: "25 mg" },
      { patient_email: 'synthetic "alias"', measurement: "12 mm" },
      { "رقم الهاتف": "٠١٢٣", fdi: 14 },
      { "البريد الإلكتروني": "synthetic@example.invalid", fdi: 24 },
      { phone: null, fdi: 44 },
    ];
    const input = JSON.stringify(notes).replace(/":/g, '"' + sep + ':' + sep);
    expect(JSON.parse(deIdentifyClinicalContext(input))).toEqual([
      { patientPhone: "[بيانات اتصال محمية]", fdi: 42 },
      { mobile: "[بيانات اتصال محمية]", dose: "25 mg" },
      { patient_email: "[بيانات اتصال محمية]", measurement: "12 mm" },
      { "رقم الهاتف": "[بيانات اتصال محمية]", fdi: 14 },
      { "البريد الإلكتروني": "[بيانات اتصال محمية]", fdi: 24 },
      { phone: null, fdi: 44 },
    ]);
  });
});

describe("Labelled plain-text contact privacy (synthetic fixtures only)", () => {
  it.each([
    ["Phone: 1234\nFDI: 42", "[بيانات اتصال محمية]\nFDI: 42"],
    ["Patient phone: +1 (202) 555-0100; dose: 25 mg", "[بيانات اتصال محمية]; dose: 25 mg"],
    ["رقم الهاتف: ١٢٣٤\nFDI: 14", "[بيانات اتصال محمية]\nFDI: 14"],
    ['{"phone":"1234","fdi":42}', '{"phone":"[بيانات اتصال محمية]","fdi":42}'],
    ["FDI: 42\nMeasurement: 12 mm", "FDI: 42\nMeasurement: 12 mm"],
  ])("redacts explicitly labelled contact values without changing adjacent clinical data (%j)", (input, expected) => {
    expect(deIdentifyClinicalContext(input)).toBe(expected);
  });
});

describe("Alternate structured record identifiers (synthetic fixtures only)", () => {
  it.each([
    [{ mrn: "ARCH-0123", fdi: 42 }, { mrn: "[معرف مريض محمي]", fdi: 42 }],
    [{ patientFileNumber: "ARCH-0456", dose: "25 mg" }, { patientFileNumber: "[معرف مريض محمي]", dose: "25 mg" }],
    [{ medical_record_number: 1234, measurement: "12 mm" }, { medical_record_number: "[معرف مريض محمي]", measurement: "12 mm" }],
    [{ "رقم الملف": "ARCH-0789", fdi: 14 }, { "رقم الملف": "[معرف مريض محمي]", fdi: 14 }],
    [{ recordId: "SYN-023", fdi: 24 }, { recordId: "[معرف مريض محمي]", fdi: 24 }],
    [{ fileNumber: null, fdi: 44 }, { fileNumber: null, fdi: 44 }],
  ])("redacts alternate record IDs without changing clinical values (%j)", (input, expected) => {
    expect(JSON.parse(deIdentifyClinicalContext(JSON.stringify(input)))).toEqual(expected);
  });
});


describe("Labelled plain-text archive identifiers (synthetic fixtures only)", () => {
  it.each([
  [
    "MRN: ARCH-0123; FDI: 42",
    "[معرف مريض محمي]; FDI: 42"
  ],
  [
    "Medical record number: SYN-A9\nDose: 25 mg",
    "[معرف مريض محمي]\nDose: 25 mg"
  ],
  [
    "Patient file ID: SYN-XY7, measurement: 12 mm",
    "[معرف مريض محمي], measurement: 12 mm"
  ],
  [
    "رقم الملف الطبي: ARCH-AB1\nFDI: 14",
    "[معرف مريض محمي]\nFDI: 14"
  ],
  [
    "FDI: 42\nMeasurement: 12 mm",
    "FDI: 42\nMeasurement: 12 mm"
  ]
])("redacts archive identifiers while preserving clinical fields (%j)", (input, expected) => {
    expect(deIdentifyClinicalContext(input)).toBe(expected);
  });
});


describe("Delimited inline archive identifiers (synthetic fixtures only)", () => {
  it.each([
  [
    "FDI: 42; MRN: ARCH-0123",
    "FDI: 42; [معرف مريض محمي]"
  ],
  [
    "Dose: 25 mg, Patient file ID: SYN-XY7; FDI: 14",
    "Dose: 25 mg, [معرف مريض محمي]; FDI: 14"
  ],
  [
    "FDI: 14، رقم الملف الطبي: ARCH-AB1؛ Dose: 25 mg",
    "FDI: 14، [معرف مريض محمي]؛ Dose: 25 mg"
  ],
  [
    "{\"note\":\"FDI: 42; MRN: ARCH-0123\",\"dose\":\"25 mg\"}",
    "{\"note\":\"FDI: 42; [معرف مريض محمي]\",\"dose\":\"25 mg\"}"
  ],
  [
    "FDI: 42; Measurement: 12 mm",
    "FDI: 42; Measurement: 12 mm"
  ]
])("masks inline archive identifiers without swallowing adjacent clinical data (%j)", (input, expected) => {
    expect(deIdentifyClinicalContext(input)).toBe(expected);
  });
});

describe("Inline short contact numbers (synthetic fixtures only)", () => {
  it.each([
  [
    "FDI: 42; Phone: 1234",
    "FDI: 42; [بيانات اتصال محمية]"
  ],
  [
    "Dose: 25 mg, patient mobile: ٠١٢٣; FDI: 14",
    "Dose: 25 mg, [بيانات اتصال محمية]; FDI: 14"
  ],
  [
    "FDI: 14، رقم الهاتف: ۱۲۳۴؛ Dose: 25 mg",
    "FDI: 14، [بيانات اتصال محمية]؛ Dose: 25 mg"
  ],
  [
    "{\"note\":\"FDI: 42; Phone: 1234\",\"dose\":\"25 mg\"}",
    "{\"note\":\"FDI: 42; [بيانات اتصال محمية]\",\"dose\":\"25 mg\"}"
  ],
  [
    "FDI: 42; Measurement: 12 mm",
    "FDI: 42; Measurement: 12 mm"
  ]
])("masks short inline phone labels and preserves clinical fields (%j)", (input, expected) => {
    expect(deIdentifyClinicalContext(input)).toBe(expected);
  });
});

describe("Structured government identity documents (synthetic fixtures only)", () => {
  it.each([
    [{ nationalId: "SYN-A123", fdi: 42 }, { nationalId: "[وثيقة هوية محمية]", fdi: 42 }],
    [{ passportNumber: 123456789, dose: "25 mg" }, { passportNumber: "[وثيقة هوية محمية]", dose: "25 mg" }],
    [{ "رقم الهوية الوطنية": "٠١٢٣", fdi: 14 }, { "رقم الهوية الوطنية": "[وثيقة هوية محمية]", fdi: 14 }],
    [{ "رقم جواز السفر": "SYN-Z9", measurement: "12 mm" }, { "رقم جواز السفر": "[وثيقة هوية محمية]", measurement: "12 mm" }],
    [{ passport: null, fdi: 44 }, { passport: null, fdi: 44 }],
    [{ fdi: 42, measurement: "12 mm" }, { fdi: 42, measurement: "12 mm" }],
  ])("masks identity document scalars without changing clinical fields (%j)", (input, expected) => {
    expect(JSON.parse(deIdentifyClinicalContext(JSON.stringify(input)))).toEqual(expected);
  });
});


describe("Delimited plain-text identity documents (synthetic fixtures only)", () => {
  it.each([
  [
    "Passport number: SYN-Z9; FDI: 42",
    "[وثيقة هوية محمية]; FDI: 42"
  ],
  [
    "FDI: 42; National ID: SYN-A123",
    "FDI: 42; [وثيقة هوية محمية]"
  ],
  [
    "Dose: 25 mg، رقم الهوية الوطنية: ٠١٢٣؛ FDI: 14",
    "Dose: 25 mg، [وثيقة هوية محمية]؛ FDI: 14"
  ],
  [
    "رقم البطاقة الشخصية: SYN-XY7\nFDI: 24",
    "[وثيقة هوية محمية]\nFDI: 24"
  ],
  [
    "{\"note\":\"FDI: 42; رقم جواز السفر: SYN-Z9\",\"dose\":\"25 mg\"}",
    "{\"note\":\"FDI: 42; [وثيقة هوية محمية]\",\"dose\":\"25 mg\"}"
  ],
  [
    "FDI: 42; Measurement: 12 mm",
    "FDI: 42; Measurement: 12 mm"
  ]
])("masks document identifiers without swallowing clinical values (%j)", (input, expected) => {
    expect(deIdentifyClinicalContext(input)).toBe(expected);
  });
});


describe("Structured birth date privacy (synthetic fixtures only)", () => {
  it.each([
  [
    {
      "dateOfBirth": "2001-02-03",
      "age": 25,
      "fdi": 42
    },
    {
      "dateOfBirth": "[تاريخ ميلاد محمي]",
      "age": 25,
      "fdi": 42
    }
  ],
  [
    {
      "birth_date": "2002-04-05",
      "visitDate": "2026-12-08"
    },
    {
      "birth_date": "[تاريخ ميلاد محمي]",
      "visitDate": "2026-12-08"
    }
  ],
  [
    {
      "dob": "2003-06-07",
      "dose": "25 mg"
    },
    {
      "dob": "[تاريخ ميلاد محمي]",
      "dose": "25 mg"
    }
  ],
  [
    {
      "تاريخ الميلاد": "2004-08-09",
      "fdi": 14
    },
    {
      "تاريخ الميلاد": "[تاريخ ميلاد محمي]",
      "fdi": 14
    }
  ],
  [
    {
      "تاريخ الولادة": "2005-10-11",
      "measurement": "12 mm"
    },
    {
      "تاريخ الولادة": "[تاريخ ميلاد محمي]",
      "measurement": "12 mm"
    }
  ],
  [
    {
      "dob": null,
      "age": 25
    },
    {
      "dob": null,
      "age": 25
    }
  ]
])("masks explicit birth dates while retaining clinical fields (%j)", (input, expected) => {
    expect(JSON.parse(deIdentifyClinicalContext(JSON.stringify(input)))).toEqual(expected);
  });
});


describe("Delimited and numeric birth date privacy (synthetic fixtures only)", () => {
  it.each([
  [
    "DOB: 2001-02-03; FDI: 42",
    "[تاريخ ميلاد محمي]; FDI: 42"
  ],
  [
    "Dose: 25 mg, Date of birth: 03/02/2001; FDI: 14",
    "Dose: 25 mg, [تاريخ ميلاد محمي]; FDI: 14"
  ],
  [
    "FDI: 14، تاريخ الميلاد: ٢٠٠١-٠٢-٠٣؛ Dose: 25 mg",
    "FDI: 14، [تاريخ ميلاد محمي]؛ Dose: 25 mg"
  ],
  [
    "{\"note\":\"FDI: 42; DOB: 2001-02-03\",\"dose\":\"25 mg\"}",
    "{\"note\":\"FDI: 42; [تاريخ ميلاد محمي]\",\"dose\":\"25 mg\"}"
  ],
  [
    "{\"dob\":20010203,\"age\":25,\"fdi\":42}",
    "{\"dob\":\"[تاريخ ميلاد محمي]\",\"age\":25,\"fdi\":42}"
  ],
  [
    "{\"dob\":null,\"visitDate\":\"2026-12-08\"}",
    "{\"dob\":null,\"visitDate\":\"2026-12-08\"}"
  ],
  [
    "FDI: 42; Visit date: 2026-12-08",
    "FDI: 42; Visit date: 2026-12-08"
  ]
])("masks labelled birth dates and retains clinical dates (%j)", (input, expected) => {
    expect(deIdentifyClinicalContext(input)).toBe(expected);
  });
});


describe("Compound structured identity privacy (synthetic fixtures only)", () => {
  it.each([
  [
    {
      "phone": [
        "1234",
        "5678"
      ],
      "fdi": 42
    },
    {
      "phone": "[بيانات اتصال محمية]",
      "fdi": 42
    }
  ],
  [
    {
      "patientAddress": {
        "line1": "Synthetic House",
        "district": "Synthetic District"
      },
      "dose": "25 mg"
    },
    {
      "patientAddress": "[عنوان محمي]",
      "dose": "25 mg"
    }
  ],
  [
    {
      "passportNumber": {
        "value": "SYN-Z9"
      },
      "fdi": 14
    },
    {
      "passportNumber": "[وثيقة هوية محمية]",
      "fdi": 14
    }
  ],
  [
    {
      "dob": [
        "2001",
        "02",
        "03"
      ],
      "age": 25
    },
    {
      "dob": "[تاريخ ميلاد محمي]",
      "age": 25
    }
  ],
  [
    {
      "clinical": {
        "patientName": {
          "given": "Synthetic",
          "family": "Fixture"
        },
        "wire": [
          0.016,
          0.022
        ]
      },
      "fdi": 24
    },
    {
      "clinical": {
        "patientName": "[اسم مريض محمي]",
        "wire": [
          0.016,
          0.022
        ]
      },
      "fdi": 24
    }
  ],
  [
    {
      "رقم الملف": {
        "nested": [
          "ARCH-SYN",
          {
            "note": "literal } and [ bracket"
          }
        ]
      },
      "fdi": 44
    },
    {
      "رقم الملف": "[معرف مريض محمي]",
      "fdi": 44
    }
  ],
  [
    {
      "phone": null,
      "clinical": {
        "measurements": [
          12,
          25
        ]
      }
    },
    {
      "phone": null,
      "clinical": {
        "measurements": [
          12,
          25
        ]
      }
    }
  ],
  [
    {
      "notes": [
        "literal phone text"
      ],
      "wire": [
        0.016,
        0.022
      ]
    },
    {
      "notes": [
        "literal phone text"
      ],
      "wire": [
        0.016,
        0.022
      ]
    }
  ]
])("masks explicit compound identity fields while retaining clinical values (%j)", (input, expected) => {
    expect(JSON.parse(deIdentifyClinicalContext(JSON.stringify(input)))).toEqual(expected);
  });
  it.each([
  [
    "{ \"\\u0070hone\" : [\"1234\"], \"measurement\": 12.00 }",
    "{ \"\\u0070hone\" : \"[بيانات اتصال محمية]\", \"measurement\": 12.00 }"
  ],
  [
    "{\"note\":\"quoted \\\"phone\\\": [1234]\",\"fdi\":42}",
    "{\"note\":\"quoted \\\"phone\\\": [1234]\",\"fdi\":42}"
  ]
])("preserves unaffected JSON tokens and escaped keys (%j)", (input, expected) => {
    expect(deIdentifyClinicalContext(input)).toBe(expected);
  });
});


describe("Decoded JSON identity scalar keys (synthetic fixtures only)", () => {
  it.each<[string, Record<string, unknown>]>([
  [
    "{\"\\u0070hone\":\"1234\",\"fdi\":42}",
    {
      "phone": "[بيانات اتصال محمية]",
      "fdi": 42
    }
  ],
  [
    "{\"\\u0064ob\":\"2001-02-03\",\"visitDate\":\"2026-12-08\"}",
    {
      "dob": "[تاريخ ميلاد محمي]",
      "visitDate": "2026-12-08"
    }
  ],
  [
    "{\"patient\\u004eame\":\"Synthetic Alias\",\"dose\":\"25 mg\"}",
    {
      "patientName": "[اسم مريض محمي]",
      "dose": "25 mg"
    }
  ],
  [
    "{\"clinical\":{\"\\u006drn\":1234,\"measurement\":12.00}}",
    {
      "clinical": {
        "mrn": "[معرف مريض محمي]",
        "measurement": 12
      }
    }
  ],
  [
    "{\"e-mail\":\"synthetic alias\",\"fdi\":14}",
    {
      "e-mail": "[بيانات اتصال محمية]",
      "fdi": 14
    }
  ],
  [
    "{\"phone\":null,\"clinical\":{\"wire\":[0.016,0.022]}}",
    {
      "phone": null,
      "clinical": {
        "wire": [
          0.016,
          0.022
        ]
      }
    }
  ],
  [
    "{\"phone\":[\"1234\",\"5678\"],\"fdi\":42}",
    {
      "phone": "[بيانات اتصال محمية]",
      "fdi": 42
    }
  ],
  [
    "{\"note\":\"literal phone text\",\"fdi\":42}",
    {
      "note": "literal phone text",
      "fdi": 42
    }
  ]
])("redacts scalar identity values with escaped keys (%j)", (input, expected) => {
    expect(JSON.parse(deIdentifyClinicalContext(input))).toEqual(expected);
  });
});

describe("Compatibility-normalized structured identity keys", () => {
  it.each([
  [
    "patient name",
    "[اسم مريض محمي]"
  ],
  [
    "patient phone",
    "[بيانات اتصال محمية]"
  ],
  [
    "ｐａｔｉｅｎｔＩＤ",
    "[معرف مريض محمي]"
  ],
  [
    "تاريخ الميلاد",
    "[تاريخ ميلاد محمي]"
  ],
  [
    "رقم الملف",
    "[معرف مريض محمي]"
  ],
  [
    "wire size",
    "SYN-A1"
  ]
])("masks compatibility-equivalent identity keys without changing clinical values (%j)", (key, expected) => {
    const input = JSON.stringify({ [key]: "SYN-A1", wire: [0.016, 0.022], fdi: 42 });
    expect(JSON.parse(deIdentifyClinicalContext(input))).toEqual({
      [key]: expected, wire: [0.016, 0.022], fdi: 42,
    });
  });
});
