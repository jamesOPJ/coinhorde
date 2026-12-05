// generated from coinwar_cup.json (plain JS so Node and the browser bundle can both import it)
export default {
  "address": "2T7BudvNDBhV2CiZCkaPCRB6ZDB15wytXWvheTuWJjZQ",
  "metadata": {
    "name": "coinwar_cup",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Coin War cups: sponsor-funded prize escrow paid to the top 3 recorded by the game referee"
  },
  "instructions": [
    {
      "name": "cancel",
      "docs": [
        "Sponsor calls the cup off before it starts: the whole prize comes back, the fee does not."
      ],
      "discriminator": [
        232,
        219,
        223,
        41,
        219,
        236,
        220,
        190
      ],
      "accounts": [
        {
          "name": "sponsor",
          "writable": true,
          "signer": true,
          "relations": [
            "cup"
          ]
        },
        {
          "name": "cup",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  117,
                  112
                ]
              },
              {
                "kind": "account",
                "path": "cup.sponsor",
                "account": "Cup"
              },
              {
                "kind": "account",
                "path": "cup.cup_id",
                "account": "Cup"
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "cup"
              }
            ]
          },
          "relations": [
            "cup"
          ]
        },
        {
          "name": "prize_mint",
          "docs": [
            "Writable only so Token-2022 transfer fees withheld in the vault can be harvested before it closes."
          ],
          "writable": true,
          "relations": [
            "cup"
          ]
        },
        {
          "name": "sponsor_token",
          "writable": true
        },
        {
          "name": "token_program"
        }
      ],
      "args": []
    },
    {
      "name": "claim",
      "docs": [
        "Winner of `place` (0 = 1st) takes prize_amount * payout_bps[place] / 10000 into their own token account."
      ],
      "discriminator": [
        62,
        198,
        214,
        193,
        213,
        159,
        108,
        210
      ],
      "accounts": [
        {
          "name": "winner",
          "signer": true
        },
        {
          "name": "cup",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  117,
                  112
                ]
              },
              {
                "kind": "account",
                "path": "cup.sponsor",
                "account": "Cup"
              },
              {
                "kind": "account",
                "path": "cup.cup_id",
                "account": "Cup"
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "cup"
              }
            ]
          },
          "relations": [
            "cup"
          ]
        },
        {
          "name": "prize_mint",
          "relations": [
            "cup"
          ]
        },
        {
          "name": "winner_token",
          "docs": [
            "Must belong to the winner (the client creates their ATA in the same transaction if needed)."
          ],
          "writable": true
        },
        {
          "name": "token_program"
        }
      ],
      "args": [
        {
          "name": "place",
          "type": "u8"
        }
      ]
    },
    {
      "name": "create_cup",
      "docs": [
        "Sponsor locks `prize_amount` of the prize token and pays the platform fee in SOL.",
        "The recorded prize is what the vault actually received (Token-2022 transfer fees are taken on the way in)."
      ],
      "discriminator": [
        111,
        24,
        131,
        0,
        59,
        231,
        160,
        88
      ],
      "accounts": [
        {
          "name": "sponsor",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "treasury",
          "writable": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "cup",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  117,
                  112
                ]
              },
              {
                "kind": "account",
                "path": "sponsor"
              },
              {
                "kind": "arg",
                "path": "cup_id"
              }
            ]
          }
        },
        {
          "name": "prize_mint"
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "cup"
              }
            ]
          }
        },
        {
          "name": "sponsor_token",
          "writable": true
        },
        {
          "name": "token_program"
        },
        {
          "name": "system_program",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "cup_id",
          "type": "u64"
        },
        {
          "name": "entry_mint",
          "type": "pubkey"
        },
        {
          "name": "start_ts",
          "type": "i64"
        },
        {
          "name": "end_ts",
          "type": "i64"
        },
        {
          "name": "payout_bps",
          "type": {
            "array": [
              "u16",
              3
            ]
          }
        },
        {
          "name": "prize_amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "init_config",
      "docs": [
        "One-time setup. Only the program's upgrade authority may call it (so nobody can front-run the deployer and",
        "make themselves admin); the caller becomes admin."
      ],
      "discriminator": [
        23,
        235,
        115,
        232,
        168,
        96,
        1,
        231
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "program",
          "address": "2T7BudvNDBhV2CiZCkaPCRB6ZDB15wytXWvheTuWJjZQ"
        },
        {
          "name": "program_data"
        },
        {
          "name": "system_program",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "treasury",
          "type": "pubkey"
        },
        {
          "name": "referee",
          "type": "pubkey"
        },
        {
          "name": "fee_lamports",
          "type": "u64"
        }
      ]
    },
    {
      "name": "settle",
      "docs": [
        "Referee records the top 3 once the cup has ended. `Pubkey::default()` = place not awarded (its share goes",
        "back to the sponsor on sweep). A place with 0 bps cannot be awarded and one wallet cannot hold two places."
      ],
      "discriminator": [
        175,
        42,
        185,
        87,
        144,
        131,
        102,
        212
      ],
      "accounts": [
        {
          "name": "referee",
          "signer": true,
          "relations": [
            "cup"
          ]
        },
        {
          "name": "cup",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  117,
                  112
                ]
              },
              {
                "kind": "account",
                "path": "cup.sponsor",
                "account": "Cup"
              },
              {
                "kind": "account",
                "path": "cup.cup_id",
                "account": "Cup"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "winners",
          "type": {
            "array": [
              "pubkey",
              3
            ]
          }
        }
      ]
    },
    {
      "name": "sweep",
      "docs": [
        "Sponsor takes back what is left and closes the cup.",
        "Settled: once every awarded place is claimed, or from end_ts + 30 days (unclaimed prizes return).",
        "Never settled: from end_ts + 7 days, full refund."
      ],
      "discriminator": [
        40,
        23,
        234,
        175,
        14,
        61,
        154,
        177
      ],
      "accounts": [
        {
          "name": "sponsor",
          "writable": true,
          "signer": true,
          "relations": [
            "cup"
          ]
        },
        {
          "name": "cup",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  117,
                  112
                ]
              },
              {
                "kind": "account",
                "path": "cup.sponsor",
                "account": "Cup"
              },
              {
                "kind": "account",
                "path": "cup.cup_id",
                "account": "Cup"
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "cup"
              }
            ]
          },
          "relations": [
            "cup"
          ]
        },
        {
          "name": "prize_mint",
          "docs": [
            "Writable only so Token-2022 transfer fees withheld in the vault can be harvested before it closes."
          ],
          "writable": true,
          "relations": [
            "cup"
          ]
        },
        {
          "name": "sponsor_token",
          "writable": true
        },
        {
          "name": "token_program"
        }
      ],
      "args": []
    },
    {
      "name": "update_config",
      "docs": [
        "Admin only. Changing the referee does not affect existing cups (each cup keeps the referee it was created with)."
      ],
      "discriminator": [
        29,
        158,
        252,
        191,
        10,
        83,
        219,
        99
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "new_admin",
          "type": {
            "option": "pubkey"
          }
        },
        {
          "name": "treasury",
          "type": "pubkey"
        },
        {
          "name": "referee",
          "type": "pubkey"
        },
        {
          "name": "fee_lamports",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "Config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "Cup",
      "discriminator": [
        71,
        249,
        44,
        247,
        22,
        4,
        162,
        124
      ]
    }
  ],
  "events": [
    {
      "name": "ConfigUpdated",
      "discriminator": [
        40,
        241,
        230,
        122,
        11,
        19,
        198,
        194
      ]
    },
    {
      "name": "CupCancelled",
      "discriminator": [
        249,
        146,
        214,
        230,
        99,
        253,
        211,
        60
      ]
    },
    {
      "name": "CupCreated",
      "discriminator": [
        174,
        150,
        78,
        167,
        27,
        200,
        175,
        249
      ]
    },
    {
      "name": "CupSettled",
      "discriminator": [
        109,
        198,
        36,
        19,
        55,
        13,
        180,
        241
      ]
    },
    {
      "name": "CupSwept",
      "discriminator": [
        76,
        95,
        83,
        33,
        203,
        25,
        93,
        230
      ]
    },
    {
      "name": "PrizeClaimed",
      "discriminator": [
        213,
        150,
        192,
        76,
        199,
        33,
        212,
        38
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "ZeroPrize",
      "msg": "Prize amount must be greater than zero"
    },
    {
      "code": 6001,
      "name": "EndBeforeStart",
      "msg": "end_ts must be after start_ts"
    },
    {
      "code": 6002,
      "name": "CupTooLong",
      "msg": "A cup may last at most 30 days"
    },
    {
      "code": 6003,
      "name": "StartInPast",
      "msg": "start_ts is more than 60 seconds in the past"
    },
    {
      "code": 6004,
      "name": "BadPayoutSplit",
      "msg": "payout_bps must add up to 10000"
    },
    {
      "code": 6005,
      "name": "NotReferee",
      "msg": "Signer is not this cup's referee"
    },
    {
      "code": 6006,
      "name": "CupNotOver",
      "msg": "The cup has not ended yet"
    },
    {
      "code": 6007,
      "name": "AlreadySettled",
      "msg": "The cup is already settled"
    },
    {
      "code": 6008,
      "name": "SettleWindowClosed",
      "msg": "Settling closed 7 days after the cup ended"
    },
    {
      "code": 6009,
      "name": "PlaceNotPaid",
      "msg": "A place with 0 bps cannot be awarded"
    },
    {
      "code": 6010,
      "name": "DuplicateWinner",
      "msg": "The same wallet cannot hold two places"
    },
    {
      "code": 6011,
      "name": "BadPlace",
      "msg": "Place must be 0, 1 or 2"
    },
    {
      "code": 6012,
      "name": "NotSettled",
      "msg": "The cup is not settled"
    },
    {
      "code": 6013,
      "name": "NotWinner",
      "msg": "Signer is not the winner of this place"
    },
    {
      "code": 6014,
      "name": "AlreadyClaimed",
      "msg": "This place has already been claimed"
    },
    {
      "code": 6015,
      "name": "NotSponsor",
      "msg": "Signer is not the sponsor"
    },
    {
      "code": 6016,
      "name": "CupStarted",
      "msg": "The cup has already started"
    },
    {
      "code": 6017,
      "name": "SweepTooEarly",
      "msg": "Too early to sweep this cup"
    },
    {
      "code": 6018,
      "name": "NotAdmin",
      "msg": "Signer is not the admin"
    },
    {
      "code": 6019,
      "name": "NotUpgradeAuthority",
      "msg": "Signer is not the program's upgrade authority"
    },
    {
      "code": 6020,
      "name": "InvalidConfig",
      "msg": "Treasury, referee and admin must be real keys"
    },
    {
      "code": 6021,
      "name": "WrongTreasury",
      "msg": "Treasury does not match config"
    },
    {
      "code": 6022,
      "name": "WrongAccount",
      "msg": "Account does not belong to this cup"
    },
    {
      "code": 6023,
      "name": "MathOverflow",
      "msg": "Arithmetic overflow"
    }
  ],
  "types": [
    {
      "name": "Config",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "docs": [
              "Receives the SOL fee of every cup."
            ],
            "type": "pubkey"
          },
          {
            "name": "referee",
            "docs": [
              "Game server key that settles cups (copied into each cup at creation)."
            ],
            "type": "pubkey"
          },
          {
            "name": "fee_lamports",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "ConfigUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "type": "pubkey"
          },
          {
            "name": "referee",
            "type": "pubkey"
          },
          {
            "name": "fee_lamports",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "Cup",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "cup_id",
            "type": "u64"
          },
          {
            "name": "sponsor",
            "type": "pubkey"
          },
          {
            "name": "referee",
            "type": "pubkey"
          },
          {
            "name": "prize_mint",
            "type": "pubkey"
          },
          {
            "name": "prize_token_program",
            "docs": [
              "SPL Token or Token-2022, whichever owns prize_mint."
            ],
            "type": "pubkey"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "entry_mint",
            "docs": [
              "Informational: holders of this coin may enter (enforced by the game server, not on-chain)."
            ],
            "type": "pubkey"
          },
          {
            "name": "prize_amount",
            "docs": [
              "What the vault received at creation; shares are computed from this."
            ],
            "type": "u64"
          },
          {
            "name": "start_ts",
            "type": "i64"
          },
          {
            "name": "end_ts",
            "type": "i64"
          },
          {
            "name": "payout_bps",
            "type": {
              "array": [
                "u16",
                3
              ]
            }
          },
          {
            "name": "winners",
            "docs": [
              "Pubkey::default() = place not awarded."
            ],
            "type": {
              "array": [
                "pubkey",
                3
              ]
            }
          },
          {
            "name": "claimed",
            "type": {
              "array": [
                "bool",
                3
              ]
            }
          },
          {
            "name": "settled",
            "type": "bool"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "vault_bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "CupCancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "cup",
            "type": "pubkey"
          },
          {
            "name": "sponsor",
            "type": "pubkey"
          },
          {
            "name": "refund",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "CupCreated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "cup",
            "type": "pubkey"
          },
          {
            "name": "sponsor",
            "type": "pubkey"
          },
          {
            "name": "cup_id",
            "type": "u64"
          },
          {
            "name": "referee",
            "type": "pubkey"
          },
          {
            "name": "prize_mint",
            "type": "pubkey"
          },
          {
            "name": "entry_mint",
            "type": "pubkey"
          },
          {
            "name": "prize_amount",
            "type": "u64"
          },
          {
            "name": "start_ts",
            "type": "i64"
          },
          {
            "name": "end_ts",
            "type": "i64"
          },
          {
            "name": "payout_bps",
            "type": {
              "array": [
                "u16",
                3
              ]
            }
          },
          {
            "name": "fee_lamports",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "CupSettled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "cup",
            "type": "pubkey"
          },
          {
            "name": "referee",
            "type": "pubkey"
          },
          {
            "name": "winners",
            "type": {
              "array": [
                "pubkey",
                3
              ]
            }
          }
        ]
      }
    },
    {
      "name": "CupSwept",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "cup",
            "type": "pubkey"
          },
          {
            "name": "sponsor",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "settled",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "PrizeClaimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "cup",
            "type": "pubkey"
          },
          {
            "name": "place",
            "type": "u8"
          },
          {
            "name": "winner",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    }
  ]
};
