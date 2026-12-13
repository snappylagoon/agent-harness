Feature: Models and providers as plugins
  The model catalogue (config/model_labs.yaml and config/model_providers.yaml, or any other catalogue plugin) fills the models registry; provider plugins fill the
  providers registry with the existing bindings; a resolver reads both. Everything runs in process on a scripted fake provider,
  so no scenario touches the network or AWS. Models are addressed provider:id, and a catalogue key such as "alpha" names one too.

  Background:
    Given a catalogue file "model_labs.yaml" containing:
      """
      labs:
        - id: acme
          name: Acme
          models:
            - id: sonnet
              name: Sonnet
              context_length: 1000000
              architecture: { input_modalities: [text, image], output_modalities: [text] }
              top_provider: { max_completion_tokens: 128000 }
              supported_parameters: [max_tokens]
            - id: glm
              name: GLM
              context_length: 200000
              architecture: { input_modalities: [text], output_modalities: [text] }
              top_provider: { max_completion_tokens: 128000 }
              supported_parameters: [max_tokens]
      """
    And a catalogue file "model_providers.yaml" containing:
      """
      providers:
        - id: bedrock-eu
          protocol: bedrock_converse
          connection: { region: eu-west-1 }
          models:
            - { id: eu.anthropic.claude-sonnet-5-5, lab_model: acme/sonnet, key: alpha }
        - id: bedrock-us
          protocol: bedrock_converse
          connection: { region: us-east-1 }
          models:
            - { id: qwen.qwen3-coder-next, lab_model: acme/glm, key: off, enabled: false }
        - id: bedrock-eu-north
          protocol: bedrock_converse
          connection: { region: eu-north-1 }
          models:
            - { id: zai.glm-5, lab_model: acme/glm, key: beta, context_length: 150000 }
        - id: ollama
          protocol: ollama
          connection: { base_url: "http://localhost:11434" }
          model_source: discovered
      """

  Scenario: models mount from the two files, one entry per enabled offering, with their lab and card
    Given a kernel with the plugin rows:
      | id        | module           | options                                                              |
      | catalogue | models/Catalogue | {"labs": "<model_labs.yaml>", "providers": "<model_providers.yaml>"} |
    Then the "models" registry lists "bedrock-eu:eu.anthropic.claude-sonnet-5-5, bedrock-eu-north:zai.glm-5"
    And the snapshot lists the "models" entry "bedrock-eu-north:zai.glm-5" owned by "catalogue"
    And the model "bedrock-eu-north:zai.glm-5" has the context window 150000
    And the model "bedrock-eu:eu.anthropic.claude-sonnet-5-5" has the context window 1000000
    And the model "bedrock-eu-north:zai.glm-5" has the key "beta", the lab "acme" and the card "acme/glm"

  Scenario: the shipped config/model_labs.yaml and config/model_providers.yaml load as they are
    Given a kernel with the plugin rows:
      | id        | module           | options                                                                        |
      | catalogue | models/Catalogue | {"labs": "config/model_labs.yaml", "providers": "config/model_providers.yaml"} |
    Then the "models" registry lists "deepseek:deepseek-flash, deepseek:deepseek-v4-pro, openrouter:openai/gpt-6-luna"
    And the plugin "catalogue" is "active"

  Scenario: the registries resolve through the labs: a card's settings reach the address, narrowed by the offering
    Given a kernel with the plugin rows:
      | id        | module            | options                                                              |
      | catalogue | models/Catalogue  | {"labs": "<model_labs.yaml>", "providers": "<model_providers.yaml>"} |
      | bedrock   | providers/Bedrock | {}                                                                   |
    Then resolving "bedrock-eu-north:zai.glm-5" through the registry catalogue gives the context window 150000 and the card "acme/glm"
    And resolving "bedrock-eu:eu.anthropic.claude-sonnet-5-5" through the registry catalogue gives the context window 1000000 and the card "acme/sonnet"

  Scenario: swapping the catalogue plugin changes what resolves, live
    Given a kernel with the plugin rows:
      | id        | module            | options                                                              |
      | catalogue | models/Catalogue  | {"labs": "<model_labs.yaml>", "providers": "<model_providers.yaml>"} |
      | bedrock   | providers/Bedrock | {}                                                                   |
    Then resolving the model "alpha" gives the provider "bedrock-eu"
    And resolving the model "bedrock-eu:eu.other-model" fails mentioning "not registered in \"models\""
    When the plugin "catalogue" is replaced by the module "models/Inline" with the options:
      """
      {
        "labs": { "labs": [ { "id": "x", "name": "X", "models": [ {
          "id": "m", "name": "M", "context_length": 8000,
          "architecture": { "input_modalities": ["text"], "output_modalities": ["text"] },
          "top_provider": { "max_completion_tokens": 2000 }, "supported_parameters": ["max_tokens"] } ] } ] },
        "providers": { "providers": [ { "id": "bedrock-eu", "protocol": "bedrock_converse", "connection": { "region": "eu-west-1" },
          "models": [ { "id": "eu.other-model", "lab_model": "x/m", "key": "other" } ] } ] }
      }
      """
    Then the "models" registry lists "bedrock-eu:eu.other-model"
    And resolving the model "other" gives the provider "bedrock-eu"
    And resolving the model "alpha" fails mentioning "not registered in \"models\""
    And the snapshot lists the "models" entry "bedrock-eu:eu.other-model" owned by "catalogue"

  Scenario: the Bedrock and Ollama plugins register a provider per row of their protocol, the file's extra region included
    Given a kernel with the plugin rows:
      | id      | module            | options |
      | bedrock | providers/Bedrock | {}      |
      | ollama  | providers/Ollama  | {}      |
    Then the "providers" registry lists "bedrock-eu, bedrock-us, bedrock-eu-north, ollama"
    And the snapshot lists the "providers" entry "ollama" owned by "ollama"
    And the snapshot lists the "providers" entry "bedrock-eu-north" owned by "bedrock"
    And the provider "bedrock-eu-north" is built from the connection region "eu-north-1"

  Scenario: unmounting a provider plugin removes its entry, and the dependents are told
    Given a kernel with the plugin rows:
      | id        | module            | options                                                              |
      | catalogue | models/Catalogue  | {"labs": "<model_labs.yaml>", "providers": "<model_providers.yaml>"} |
      | bedrock   | providers/Bedrock | {}                                                                   |
      | watcher   | cordis:watcher    | {}                                                                   |
    Then resolving the model "alpha" gives the provider "bedrock-eu"
    When the plugin "bedrock" is unmounted
    Then resolving the model "alpha" fails mentioning "not registered in \"providers\""
    And the "providers" registry lists nothing
    And the "models" registry lists "bedrock-eu:eu.anthropic.claude-sonnet-5-5, bedrock-eu-north:zai.glm-5"
    And the plugin "watcher" is "active"
    And the log contains "watcher saw providers removed bedrock-eu"
    When the plugin "bedrock" is mounted again from "providers/Bedrock" with the options:
      """
      {}
      """
    Then resolving the model "alpha" gives the provider "bedrock-eu"
    And the log contains "watcher saw providers added bedrock-eu"

  Scenario: a model resolved through the registries yields a working fake generation
    Given a kernel with the plugin rows:
      | id   | module         | options                                                  |
      | fake | providers/Fake | {"replies": ["first answer", "second answer"]}           |
    Then the "models" registry lists "fake:scripted"
    And the "providers" registry lists "fake"
    When I ask "fake:scripted" through the registries: "hello"
    Then the answer is "first answer"
    When I ask "fake:scripted" through the registries: "again"
    Then the answer is "second answer"
    And the fake provider "fake" has been sent 2 calls

  Scenario: a client held across a provider replacement reaches the new provider
    Given a kernel with the plugin rows:
      | id   | module         | options                       |
      | fake | providers/Fake | {"replies": ["old answer"]}   |
    And I hold a registry client
    When I ask the held client "fake:scripted": "hello"
    Then the answer is "old answer"
    When the plugin "fake" is replaced by the module "providers/Fake" with the options:
      """
      {"replies": ["new answer"]}
      """
    And I ask the held client "fake:scripted": "hello"
    Then the answer is "new answer"

  Scenario: after the fake plugin is unmounted the model no longer resolves
    Given a kernel with the plugin rows:
      | id   | module         | options |
      | fake | providers/Fake | {}      |
    When the plugin "fake" is unmounted
    Then the "models" registry lists nothing
    And asking "fake:scripted" through the registries fails

  Scenario Outline: invalid options are refused and the plugin fails alone
    Given a kernel with the plugin rows:
      | id   | module   | options   |
      | bad  | <module> | <options> |
      | good | providers/Fake | {}  |
    Then the plugin "bad" is "failed" with an error mentioning "<text>"
    And the plugin "good" is "active"
    And the "providers" registry lists "fake"

    Examples:
      | module            | options                       | text    |
      | providers/Fake    | {"replies": []}               | replies |
      | providers/Fake    | {"colour": "red"}             | colour  |
      | providers/Bedrock | {"regions": {"x": ""}}        | regions |
      | providers/Ollama  | {"baseUrl": "not a url"}      | baseUrl |
      | models/Catalogue  | {"labs": 3}                   | labs    |
      | models/Inline     | {"models": [{"key": "a"}]}    | models  |
