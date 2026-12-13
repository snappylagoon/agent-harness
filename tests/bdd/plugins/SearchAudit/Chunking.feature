Feature: Chunking takes time in proportion to the text, whatever the text is

  A message of megabytes, a run of white space or a blob with no boundary is embedded like any other text: the drain holds a
  database transaction while it chunks, so a quadratic chunker (a look-behind over a run of spaces, a binary search that joined
  the whole rest of a blob at each probe) would stall every search of the tenant behind it.

  Scenario Outline: <what> is chunked in linear time
    Given <text>
    When the text is chunked for a window of 512 tokens
    Then the chunking took less than 15000 ms
    And the chunks hold every character of the text, and none splits a pair of code units

    Examples:
      | what                  | text                                                           |
      | a long run of spaces  | a text of 400000 spaces between two words                      |
      | a blob                | a text of 2000000 characters with no boundary at all           |
      | emoji                 | a text of 500000 emoji                                         |
      | Windows line ends     | a text of 100000 short paragraphs with Windows line ends       |
