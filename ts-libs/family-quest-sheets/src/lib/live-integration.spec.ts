describe.skip('Family Quest live Google integration (opt-in)', () => {
  it('requires explicit authorization and credentials', () => {
    // Live execution is gated by environment variables and owner authorization.
    expect(process.env['FAMILY_QUEST_LIVE_INTEGRATION']).toBe('1');
  });
});
